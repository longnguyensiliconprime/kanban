import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Board, Card, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { cardSummarySelect, lockBoard, userBrief } from './boards.service';
import { CommentDto, CreateCardDto, MoveCardDto, UpdateCardDto } from './dto/board.dto';

@Injectable()
export class CardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  async create(ctx: Ctx, columnId: string, dto: CreateCardDto) {
    const col = await this.prisma.column.findUnique({ where: { id: columnId } });
    if (!col) throw new NotFoundException('Cột không tồn tại');
    const { board } = await this.access.boardForEdit(ctx.user.id, col.boardId);
    if (dto.assigneeId) await this.assertAssignable(board, dto.assigneeId);
    return this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const count = await tx.card.count({ where: { columnId, archivedAt: null } });
      const card = await tx.card.create({
        data: {
          boardId: board.id, columnId, title: dto.title, description: dto.description ?? '',
          priority: dto.priority, assigneeId: dto.assigneeId, dueDate: dto.dueDate,
          position: count, createdById: ctx.user.id,
        },
        select: cardSummarySelect,
      });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.created', entityType: 'card', entityId: card.id,
        metadata: { boardId: board.id, title: card.title, column: col.name },
      });
      return card;
    });
  }

  async get(userId: string, cardId: string) {
    const { membership, board } = await this.access.card(userId, cardId);
    const card = await this.prisma.card.findUniqueOrThrow({
      where: { id: cardId },
      include: {
        assignee: userBrief,
        createdBy: userBrief,
        column: { select: { id: true, name: true } },
        comments: { orderBy: { createdAt: 'asc' }, include: { author: userBrief } },
      },
    });
    const role = membership.role;
    return {
      ...card,
      comments: card.comments.map((c) => ({
        ...c,
        canEdit: Policy.canEditComment(userId, c),
        canDelete: Policy.canDeleteComment(role, userId, c),
      })),
      permissions: {
        canEdit: Policy.editBoardContent(role) && !board.archivedAt,
        canDelete: Policy.canDeleteCard(role, userId, card) && !board.archivedAt,
        canComment: Policy.comment(role) && !board.archivedAt,
      },
    };
  }

  async update(ctx: Ctx, cardId: string, dto: UpdateCardDto) {
    const { card, board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (dto.assigneeId) await this.assertAssignable(board, dto.assigneeId);
    const data: Prisma.CardUncheckedUpdateInput = {};
    const changes: Record<string, unknown> = {};
    const track = <K extends 'title' | 'priority' | 'assigneeId' | 'dueDate'>(k: K) => {
      if (dto[k] === undefined) return;
      const before = card[k] instanceof Date ? (card[k] as Date).toISOString() : card[k];
      const after = dto[k] instanceof Date ? (dto[k] as Date).toISOString() : dto[k];
      if (before !== after) {
        (data as Record<string, unknown>)[k] = dto[k];
        changes[k] = { from: before, to: after };
      }
    };
    (['title', 'priority', 'assigneeId', 'dueDate'] as const).forEach(track);
    if (dto.description !== undefined && dto.description !== card.description) {
      data.description = dto.description;
      changes.description = { changed: true }; // không ghi nội dung vào log
    }
    if (!Object.keys(changes).length) return this.get(ctx.user.id, cardId);
    await this.prisma.$transaction(async (tx) => {
      await tx.card.update({ where: { id: cardId }, data });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.updated', entityType: 'card', entityId: cardId,
        metadata: { boardId: board.id, title: card.title, changes } as Prisma.InputJsonValue,
      });
    });
    return this.get(ctx.user.id, cardId);
  }

  /** Di chuyển thẻ tới vị trí `index` trong cột đích (đánh số lại vị trí cả hai cột). */
  async move(ctx: Ctx, cardId: string, dto: MoveCardDto) {
    const { card, board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (card.archivedAt) throw new BadRequestException('Thẻ đã lưu trữ');
    await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const [fromCol, toCol] = await Promise.all([
        tx.column.findUniqueOrThrow({ where: { id: card.columnId } }),
        tx.column.findUnique({ where: { id: dto.columnId } }),
      ]);
      if (!toCol || toCol.boardId !== board.id) throw new BadRequestException('Cột đích không thuộc board này');
      const current = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      const targetCards = await tx.card.findMany({
        where: { columnId: toCol.id, archivedAt: null, id: { not: cardId } },
        orderBy: { position: 'asc' },
        select: { id: true, position: true },
      });
      const index = Math.min(dto.index, targetCards.length);
      targetCards.splice(index, 0, { id: cardId, position: -1 });
      await tx.card.update({ where: { id: cardId }, data: { columnId: toCol.id } });
      await this.renumber(tx, targetCards);
      if (current.columnId !== toCol.id) {
        const src = await tx.card.findMany({
          where: { columnId: current.columnId, archivedAt: null }, orderBy: { position: 'asc' },
          select: { id: true, position: true },
        });
        await this.renumber(tx, src);
      }
      const moved = current.columnId !== toCol.id || current.position !== index;
      if (moved) {
        await this.audit.log(tx, ctx, {
          workspaceId: board.workspaceId, action: 'card.moved', entityType: 'card', entityId: cardId,
          metadata: { boardId: board.id, title: card.title, from: fromCol.name, to: toCol.name, index },
        });
      }
    });
    return { ok: true };
  }

  async setArchived(ctx: Ctx, cardId: string, archived: boolean) {
    const { card, board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (!!card.archivedAt === archived) return { ok: true };
    await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      if (archived) {
        await tx.card.update({ where: { id: cardId }, data: { archivedAt: new Date() } });
        const rest = await tx.card.findMany({
          where: { columnId: card.columnId, archivedAt: null }, orderBy: { position: 'asc' }, select: { id: true, position: true },
        });
        await this.renumber(tx, rest);
      } else {
        const count = await tx.card.count({ where: { columnId: card.columnId, archivedAt: null } });
        await tx.card.update({ where: { id: cardId }, data: { archivedAt: null, position: count } });
      }
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: archived ? 'card.archived' : 'card.restored',
        entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title },
      });
    });
    return { ok: true };
  }

  async remove(ctx: Ctx, cardId: string) {
    const { card, board, membership } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (!Policy.canDeleteCard(membership.role, ctx.user.id, card)) {
      throw new ForbiddenException('Chỉ người tạo thẻ hoặc Admin được xóa vĩnh viễn');
    }
    await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      await tx.card.delete({ where: { id: cardId } });
      if (!card.archivedAt) {
        const rest = await tx.card.findMany({
          where: { columnId: card.columnId, archivedAt: null }, orderBy: { position: 'asc' }, select: { id: true, position: true },
        });
        await this.renumber(tx, rest);
      }
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.deleted', entityType: 'card', entityId: cardId,
        metadata: { boardId: board.id, title: card.title },
      });
    });
  }

  // ---- Comments --------------------------------------------------------------

  async addComment(ctx: Ctx, cardId: string, dto: CommentDto) {
    const { board, membership } = await this.access.card(ctx.user.id, cardId);
    if (!Policy.comment(membership.role)) throw new ForbiddenException('Không đủ quyền');
    if (board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.comment.create({ data: { cardId, authorId: ctx.user.id, body: dto.body }, include: { author: userBrief } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.created', entityType: 'comment', entityId: c.id,
        metadata: { boardId: board.id, cardId },
      });
      return { ...c, canEdit: true, canDelete: true };
    });
  }

  async editComment(ctx: Ctx, commentId: string, dto: CommentDto) {
    const { comment, board, membership } = await this.findComment(ctx.user.id, commentId);
    if (!Policy.canEditComment(ctx.user.id, comment)) throw new ForbiddenException('Chỉ tác giả được sửa bình luận');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.comment.update({ where: { id: commentId }, data: { body: dto.body }, include: { author: userBrief } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.updated', entityType: 'comment', entityId: commentId,
        metadata: { boardId: board.id, cardId: comment.cardId },
      });
      return { ...c, canEdit: true, canDelete: Policy.canDeleteComment(membership.role, ctx.user.id, c) };
    });
  }

  async deleteComment(ctx: Ctx, commentId: string) {
    const { comment, board, membership } = await this.findComment(ctx.user.id, commentId);
    if (!Policy.canDeleteComment(membership.role, ctx.user.id, comment)) throw new ForbiddenException('Không đủ quyền');
    await this.prisma.$transaction(async (tx) => {
      await tx.comment.delete({ where: { id: commentId } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.deleted', entityType: 'comment', entityId: commentId,
        metadata: { boardId: board.id, cardId: comment.cardId, authorId: comment.authorId },
      });
    });
  }

  // ---------------------------------------------------------------------------

  private async findComment(userId: string, commentId: string) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) throw new NotFoundException('Bình luận không tồn tại');
    const r = await this.access.card(userId, comment.cardId);
    if (r.board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    return { comment, ...r };
  }

  private async assertAssignable(board: Board, userId: string) {
    const m = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: board.workspaceId, userId } },
    });
    if (!m || !Policy.canViewBoard(m.role, userId, board)) {
      throw new BadRequestException('Người được phân công phải là thành viên có quyền xem board');
    }
  }

  private async renumber(tx: Tx, cards: Pick<Card, 'id' | 'position'>[]) {
    await Promise.all(
      cards.map((c, i) => (c.position === i ? null : tx.card.update({ where: { id: c.id }, data: { position: i } }))),
    );
  }
}
