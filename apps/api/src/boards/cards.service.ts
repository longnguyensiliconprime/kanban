import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Board, Card, Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { EventsService } from '../events/events.service';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { cardSummarySelect, lockBoard, userBrief } from './boards.service';
import { CommentDto, CreateCardDto, MoveCardDto, UpdateCardDto } from './dto/board.dto';

type EditMeta = Record<string, { by: string; v: number }>;
const EDITABLE = ['title', 'description', 'priority', 'assigneeId', 'dueDate'] as const;
type Editable = (typeof EDITABLE)[number];

/** Một trường bị ghi đè: người đã sửa trường đó sau phiên bản mà người ghi đè nhìn thấy. */
interface Overwrite { field: Editable | 'position'; userId: string; previous: unknown; next: unknown }

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

/** Dữ liệu thẻ gửi kèm webhook/real-time (người nhận đều có quyền xem board). */
const cardPayload = (c: Card, columnName?: string) => ({
  id: c.id, boardId: c.boardId, columnId: c.columnId, column: columnName, title: c.title, description: c.description,
  priority: c.priority, assigneeId: c.assigneeId, dueDate: iso(c.dueDate), position: c.position,
  archivedAt: iso(c.archivedAt), version: c.version, createdById: c.createdById,
});

@Injectable()
export class CardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly events: EventsService,
    private readonly attachments: AttachmentsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async create(ctx: Ctx, columnId: string, dto: CreateCardDto) {
    const col = await this.prisma.column.findUnique({ where: { id: columnId } });
    if (!col) throw new NotFoundException('Cột không tồn tại');
    const { board } = await this.access.boardForEdit(ctx.user.id, col.boardId);
    if (dto.assigneeId) await this.assertAssignable(board, dto.assigneeId);
    return this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, board.id);
      const count = await tx.card.count({ where: { columnId, archivedAt: null } });
      const created = await tx.card.create({
        data: {
          boardId: board.id, columnId, title: dto.title, description: dto.description ?? '',
          priority: dto.priority, assigneeId: dto.assigneeId, dueDate: dto.dueDate,
          position: count, createdById: ctx.user.id,
        },
      });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.created', entityType: 'card', entityId: created.id,
        metadata: { boardId: board.id, title: created.title, column: col.name },
      });
      await ev.emit({ type: 'card.created', workspaceId: board.workspaceId, boardId: board.id, data: { card: cardPayload(created, col.name) } });
      return tx.card.findUniqueOrThrow({ where: { id: created.id }, select: cardSummarySelect });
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
        attachments: { orderBy: { createdAt: 'asc' }, include: { uploader: { select: { id: true, name: true } } } },
      },
    });
    const role = membership.role;
    const { editMeta: _meta, attachments, ...rest } = card;
    return {
      ...rest,
      comments: card.comments.map((c) => ({
        ...c,
        canEdit: Policy.canEditComment(userId, c),
        canDelete: Policy.canDeleteComment(role, userId, c),
      })),
      attachments: attachments.map((a) => ({
        id: a.id, cardId: a.cardId, filename: a.filename, mimeType: a.mimeType, size: a.size, createdAt: a.createdAt,
        uploaderId: a.uploaderId, uploader: a.uploader,
        previewable: /^image\/(png|jpeg|gif|webp)$|^application\/pdf$/.test(a.mimeType),
        canDelete: Policy.canDeleteAttachment(role, userId, a) && !board.archivedAt,
      })),
      permissions: {
        canEdit: Policy.editBoardContent(role) && !board.archivedAt,
        canDelete: Policy.canDeleteCard(role, userId, card) && !board.archivedAt,
        canComment: Policy.comment(role) && !board.archivedAt,
        canUpload: Policy.uploadAttachment(role) && !board.archivedAt && !card.archivedAt,
      },
    };
  }

  /**
   * Last-write-wins có phát hiện ghi đè: khóa hàng thẻ, so trường nào người khác đã sửa sau `baseVersion`
   * mà request này lại sửa tiếp → báo cho người bị ghi đè (real-time, kèm giá trị của họ) và cho người ghi.
   */
  async update(ctx: Ctx, cardId: string, dto: UpdateCardDto) {
    const { board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (dto.assigneeId) await this.assertAssignable(board, dto.assigneeId);
    const result = await this.events.transaction(async (tx, ev) => {
      await tx.$queryRaw`SELECT id FROM "Card" WHERE id = ${cardId} FOR UPDATE`;
      const card = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      const data: Prisma.CardUncheckedUpdateInput = {};
      const changes: Record<string, unknown> = {};
      const changed: Editable[] = [];
      for (const k of EDITABLE) {
        if (dto[k] === undefined) continue;
        const before = iso(card[k]);
        const after = iso(dto[k]);
        if (before === after) continue;
        (data as Record<string, unknown>)[k] = dto[k];
        changed.push(k);
        // Không ghi nội dung mô tả vào audit log.
        changes[k] = k === 'description' ? { changed: true } : { from: before, to: after };
      }
      if (!changed.length) return { overwrites: [] as Overwrite[], card };

      const meta = (card.editMeta ?? {}) as EditMeta;
      const version = card.version + 1;
      const overwrites = this.detectOverwrites(meta, changed, dto.baseVersion, ctx.user.id)
        .map((o) => ({ ...o, previous: iso(card[o.field as Editable]), next: iso(dto[o.field as Editable]) }));
      for (const k of changed) meta[k] = { by: ctx.user.id, v: version };
      const updated = await tx.card.update({ where: { id: cardId }, data: { ...data, version, editMeta: meta } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.updated', entityType: 'card', entityId: cardId,
        metadata: {
          boardId: board.id, title: card.title, changes,
          ...(overwrites.length && { overwrote: overwrites.map((o) => ({ field: o.field, userId: o.userId })) }),
        } as Prisma.InputJsonValue,
      });
      await ev.emit({
        type: 'card.updated', workspaceId: board.workspaceId, boardId: board.id,
        data: { card: cardPayload(updated), changed },
      });
      return { overwrites, card: updated };
    });
    await this.notifyOverwrites(ctx, board, result.card, result.overwrites);
    return { ...(await this.get(ctx.user.id, cardId)), overwrote: await this.describeOverwrites(result.overwrites) };
  }

  /** Di chuyển thẻ tới vị trí `index` trong cột đích (đánh số lại vị trí cả hai cột). */
  async move(ctx: Ctx, cardId: string, dto: MoveCardDto) {
    const { card: seen, board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (seen.archivedAt) throw new BadRequestException('Thẻ đã lưu trữ');
    const result = await this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, board.id);
      const current = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      if (current.archivedAt) throw new BadRequestException('Thẻ đã lưu trữ');
      const [fromCol, toCol] = await Promise.all([
        tx.column.findUniqueOrThrow({ where: { id: current.columnId } }),
        tx.column.findUnique({ where: { id: dto.columnId } }),
      ]);
      if (!toCol || toCol.boardId !== board.id) throw new BadRequestException('Cột đích không thuộc board này');
      const targetCards = await tx.card.findMany({
        where: { columnId: toCol.id, archivedAt: null, id: { not: cardId } },
        orderBy: { position: 'asc' },
        select: { id: true, position: true },
      });
      const index = Math.min(dto.index, targetCards.length);
      const moved = current.columnId !== toCol.id || current.position !== index;
      if (!moved) return { overwrites: [] as Overwrite[], card: current };
      targetCards.splice(index, 0, { id: cardId, position: -1 });
      const meta = (current.editMeta ?? {}) as EditMeta;
      const version = current.version + 1;
      const overwrites = this.detectOverwrites(meta, ['position'], dto.baseVersion, ctx.user.id)
        .map((o) => ({ ...o, previous: fromCol.name, next: toCol.name }));
      meta.position = { by: ctx.user.id, v: version };
      await tx.card.update({ where: { id: cardId }, data: { columnId: toCol.id, version, editMeta: meta } });
      await this.renumber(tx, targetCards);
      if (current.columnId !== toCol.id) {
        const src = await tx.card.findMany({
          where: { columnId: current.columnId, archivedAt: null }, orderBy: { position: 'asc' },
          select: { id: true, position: true },
        });
        await this.renumber(tx, src);
      }
      const updated = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.moved', entityType: 'card', entityId: cardId,
        metadata: { boardId: board.id, title: current.title, from: fromCol.name, to: toCol.name, index },
      });
      await ev.emit({
        type: 'card.moved', workspaceId: board.workspaceId, boardId: board.id,
        data: { card: cardPayload(updated, toCol.name), from: { columnId: fromCol.id, column: fromCol.name }, to: { columnId: toCol.id, column: toCol.name, index } },
      });
      return { overwrites, card: updated };
    });
    await this.notifyOverwrites(ctx, board, result.card, result.overwrites);
    return { ok: true, version: result.card.version, overwrote: await this.describeOverwrites(result.overwrites) };
  }

  async setArchived(ctx: Ctx, cardId: string, archived: boolean) {
    const { card, board } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (!!card.archivedAt === archived) return { ok: true };
    await this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, board.id);
      let updated: Card;
      if (archived) {
        updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: new Date(), version: { increment: 1 } } });
        const rest = await tx.card.findMany({
          where: { columnId: card.columnId, archivedAt: null }, orderBy: { position: 'asc' }, select: { id: true, position: true },
        });
        await this.renumber(tx, rest);
      } else {
        const count = await tx.card.count({ where: { columnId: card.columnId, archivedAt: null } });
        updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: null, position: count, version: { increment: 1 } } });
      }
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: archived ? 'card.archived' : 'card.restored',
        entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title },
      });
      await ev.emit({
        type: archived ? 'card.archived' : 'card.restored', workspaceId: board.workspaceId, boardId: board.id,
        data: { card: cardPayload(updated) },
      });
    });
    return { ok: true };
  }

  async remove(ctx: Ctx, cardId: string) {
    const { card, board, membership } = await this.access.cardForEdit(ctx.user.id, cardId);
    if (!Policy.canDeleteCard(membership.role, ctx.user.id, card)) {
      throw new ForbiddenException('Chỉ người tạo thẻ hoặc Admin được xóa vĩnh viễn');
    }
    await this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, board.id);
      const keys = await this.attachments.keysFor(tx, { cardId });
      await tx.card.delete({ where: { id: cardId } });
      if (!card.archivedAt) {
        const rest = await tx.card.findMany({
          where: { columnId: card.columnId, archivedAt: null }, orderBy: { position: 'asc' }, select: { id: true, position: true },
        });
        await this.renumber(tx, rest);
      }
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'card.deleted', entityType: 'card', entityId: cardId,
        metadata: { boardId: board.id, title: card.title, ...(keys.length && { attachments: keys.length }) },
      });
      await ev.emit({
        type: 'card.deleted', workspaceId: board.workspaceId, boardId: board.id,
        data: { card: { id: card.id, boardId: board.id, columnId: card.columnId, title: card.title } },
      });
      // Tệp được xóa khỏi đĩa sau khi commit (rollback → tệp vẫn còn).
      ev.afterCommit(() => this.attachments.deleteFiles(keys));
    });
  }

  // ---- Comments --------------------------------------------------------------

  async addComment(ctx: Ctx, cardId: string, dto: CommentDto) {
    const { board, membership } = await this.access.card(ctx.user.id, cardId);
    if (!Policy.comment(membership.role)) throw new ForbiddenException('Không đủ quyền');
    if (board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    return this.events.transaction(async (tx, ev) => {
      const c = await tx.comment.create({ data: { cardId, authorId: ctx.user.id, body: dto.body }, include: { author: userBrief } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.created', entityType: 'comment', entityId: c.id,
        metadata: { boardId: board.id, cardId },
      });
      await ev.emit({
        type: 'comment.created', workspaceId: board.workspaceId, boardId: board.id,
        data: { comment: { id: c.id, cardId, boardId: board.id, authorId: c.authorId, body: c.body, createdAt: iso(c.createdAt) } },
      });
      return { ...c, canEdit: true, canDelete: true };
    });
  }

  async editComment(ctx: Ctx, commentId: string, dto: CommentDto) {
    const { comment, board, membership } = await this.findComment(ctx.user.id, commentId);
    if (!Policy.canEditComment(ctx.user.id, comment)) throw new ForbiddenException('Chỉ tác giả được sửa bình luận');
    return this.events.transaction(async (tx, ev) => {
      const c = await tx.comment.update({ where: { id: commentId }, data: { body: dto.body }, include: { author: userBrief } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.updated', entityType: 'comment', entityId: commentId,
        metadata: { boardId: board.id, cardId: comment.cardId },
      });
      await ev.emit({
        type: 'comment.updated', workspaceId: board.workspaceId, boardId: board.id,
        data: { comment: { id: c.id, cardId: c.cardId, boardId: board.id, authorId: c.authorId, body: c.body, updatedAt: iso(c.updatedAt) } },
      });
      return { ...c, canEdit: true, canDelete: Policy.canDeleteComment(membership.role, ctx.user.id, c) };
    });
  }

  async deleteComment(ctx: Ctx, commentId: string) {
    const { comment, board, membership } = await this.findComment(ctx.user.id, commentId);
    if (!Policy.canDeleteComment(membership.role, ctx.user.id, comment)) throw new ForbiddenException('Không đủ quyền');
    await this.events.transaction(async (tx, ev) => {
      await tx.comment.delete({ where: { id: commentId } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'comment.deleted', entityType: 'comment', entityId: commentId,
        metadata: { boardId: board.id, cardId: comment.cardId, authorId: comment.authorId },
      });
      await ev.emit({
        type: 'comment.deleted', workspaceId: board.workspaceId, boardId: board.id,
        data: { comment: { id: commentId, cardId: comment.cardId, boardId: board.id, authorId: comment.authorId } },
      });
    });
  }

  // ---------------------------------------------------------------------------

  private detectOverwrites(meta: EditMeta, fields: string[], baseVersion: number | undefined, actorId: string) {
    if (baseVersion === undefined) return [];
    return fields
      .filter((f) => meta[f] && meta[f].v > baseVersion && meta[f].by !== actorId)
      .map((f) => ({ field: f as Overwrite['field'], userId: meta[f].by }));
  }

  /** Gửi thông báo riêng (phòng user:<id>) cho người bị ghi đè — chỉ khi họ vẫn còn quyền xem board. */
  private async notifyOverwrites(ctx: Ctx, board: Board, card: Card, overwrites: Overwrite[]) {
    if (!overwrites.length) return;
    const actor = await this.prisma.user.findUnique({ where: { id: ctx.user.id }, select: { id: true, name: true } });
    const byUser = new Map<string, Overwrite[]>();
    for (const o of overwrites) byUser.set(o.userId, [...(byUser.get(o.userId) ?? []), o]);
    for (const [userId, list] of byUser) {
      const allowed = await this.access.board(userId, board.id).then(() => true, () => false);
      if (!allowed) continue;
      this.realtime.emitToUser(userId, 'card:overwritten', {
        boardId: board.id, cardId: card.id, cardTitle: card.title, by: actor,
        fields: list.map((o) => ({ field: o.field, yourValue: o.previous, newValue: o.next })),
      });
    }
  }

  private async describeOverwrites(overwrites: Overwrite[]) {
    if (!overwrites.length) return [];
    const users = await this.prisma.user.findMany({ where: { id: { in: overwrites.map((o) => o.userId) } }, select: { id: true, name: true } });
    return overwrites.map((o) => ({ field: o.field, user: users.find((u) => u.id === o.userId) ?? { id: o.userId, name: '?' } }));
  }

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
