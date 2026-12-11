import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AccessService } from '../common/access.service';
import { EventsService } from '../events/events.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { ColumnDto, CreateBoardDto, ReorderColumnsDto, UpdateBoardDto } from './dto/board.dto';

export const userBrief = { select: { id: true, name: true, email: true } } as const;

export const cardSummarySelect = {
  id: true, columnId: true, title: true, priority: true, dueDate: true, position: true,
  archivedAt: true, createdById: true, updatedAt: true, version: true,
  assignee: userBrief,
  _count: { select: { comments: true, attachments: true } },
} satisfies Prisma.CardSelect;

/** Khóa hàng board để tuần tự hóa các thao tác thay đổi thứ tự trong cùng board. */
export const lockBoard = (tx: Tx, boardId: string) =>
  tx.$queryRaw`SELECT id FROM "Board" WHERE id = ${boardId} FOR UPDATE`;

@Injectable()
export class BoardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly events: EventsService,
    private readonly attachments: AttachmentsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async list(userId: string, workspaceId: string, archived = false) {
    const m = await this.access.membership(userId, workspaceId);
    const boards = await this.prisma.board.findMany({
      where: { workspaceId, archivedAt: archived ? { not: null } : null },
      include: { createdBy: userBrief, _count: { select: { cards: { where: { archivedAt: null } } } } },
      orderBy: { createdAt: 'asc' },
    });
    return boards
      .filter((b) => Policy.canViewBoard(m.role, userId, b))
      .map((b) => ({
        id: b.id, name: b.name, description: b.description, visibility: b.visibility,
        archivedAt: b.archivedAt, createdBy: b.createdBy, cardCount: b._count.cards,
        canManage: Policy.canManageBoard(m.role, userId, b),
      }));
  }

  async create(ctx: Ctx, workspaceId: string, dto: CreateBoardDto) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.createBoard(m.role)) throw new ForbiddenException('Viewer không thể tạo board');
    const columns = (dto.columns ?? ['To do', 'In progress', 'Done']).map((n) => n.trim()).filter(Boolean);
    return this.prisma.$transaction(async (tx) => {
      const board = await tx.board.create({
        data: {
          workspaceId, name: dto.name, description: dto.description ?? '',
          visibility: dto.visibility ?? 'WORKSPACE', createdById: ctx.user.id,
          columns: { create: columns.map((name, position) => ({ name, position })) },
        },
      });
      await this.audit.log(tx, ctx, {
        workspaceId, action: 'board.created', entityType: 'board', entityId: board.id,
        metadata: { name: board.name, visibility: board.visibility },
      });
      return board;
    });
  }

  async get(userId: string, boardId: string) {
    const { board, membership } = await this.access.board(userId, boardId);
    const [columns, members] = await Promise.all([
      this.prisma.column.findMany({
        where: { boardId },
        orderBy: { position: 'asc' },
        include: { cards: { where: { archivedAt: null }, orderBy: { position: 'asc' }, select: cardSummarySelect } },
      }),
      this.prisma.membership.findMany({ where: { workspaceId: board.workspaceId }, select: { role: true, user: userBrief } }),
    ]);
    const role = membership.role;
    return {
      ...board,
      columns,
      // Người có thể được phân công: thành viên nhìn thấy được board.
      assignableUsers: members.filter((mm) => Policy.canViewBoard(mm.role, mm.user.id, board)).map((mm) => mm.user),
      permissions: {
        role,
        canEdit: Policy.editBoardContent(role) && !board.archivedAt,
        canManage: Policy.canManageBoard(role, userId, board),
        canComment: Policy.comment(role),
      },
    };
  }

  async update(ctx: Ctx, boardId: string, dto: UpdateBoardDto) {
    const { board, membership } = await this.access.board(ctx.user.id, boardId);
    if (!Policy.canManageBoard(membership.role, ctx.user.id, board)) throw new ForbiddenException('Không đủ quyền');
    return this.events.transaction(async (tx, ev) => {
      const updated = await tx.board.update({ where: { id: boardId }, data: dto });
      const changes: Record<string, unknown> = {};
      for (const k of ['name', 'visibility'] as const) {
        if (dto[k] !== undefined && dto[k] !== board[k]) changes[k] = { from: board[k], to: dto[k] };
      }
      if (dto.description !== undefined && dto.description !== board.description) changes.description = { changed: true };
      if (Object.keys(changes).length) {
        await this.audit.log(tx, ctx, {
          workspaceId: board.workspaceId, action: 'board.updated', entityType: 'board', entityId: boardId,
          metadata: changes as Prisma.InputJsonValue,
        });
        await ev.emit({ type: 'board.updated', workspaceId: board.workspaceId, boardId, data: { changes: Object.keys(changes) } });
        // Board chuyển sang riêng tư → ai không còn quyền xem bị đẩy khỏi phòng real-time.
        if (changes.visibility) ev.afterCommit(() => this.realtime.revalidateBoard(boardId));
      }
      return updated;
    });
  }

  async setArchived(ctx: Ctx, boardId: string, archived: boolean) {
    const { board, membership } = await this.access.board(ctx.user.id, boardId);
    if (!Policy.canManageBoard(membership.role, ctx.user.id, board)) throw new ForbiddenException('Không đủ quyền');
    return this.events.transaction(async (tx, ev) => {
      const updated = await tx.board.update({ where: { id: boardId }, data: { archivedAt: archived ? new Date() : null } });
      await ev.emit({ type: archived ? 'board.archived' : 'board.restored', workspaceId: board.workspaceId, boardId, data: {} });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: archived ? 'board.archived' : 'board.restored',
        entityType: 'board', entityId: boardId, metadata: { name: board.name },
      });
      return updated;
    });
  }

  async remove(ctx: Ctx, boardId: string) {
    const { board, membership } = await this.access.board(ctx.user.id, boardId);
    if (!Policy.canManageBoard(membership.role, ctx.user.id, board)) throw new ForbiddenException('Không đủ quyền');
    await this.events.transaction(async (tx, ev) => {
      const cardCount = await tx.card.count({ where: { boardId } });
      const keys = await this.attachments.keysFor(tx, { boardId });
      await tx.board.delete({ where: { id: boardId } });
      ev.afterCommit(() => this.attachments.deleteFiles(keys));
      ev.afterCommit(() => this.realtime.closeBoard(boardId));
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'board.deleted', entityType: 'board', entityId: boardId,
        metadata: { name: board.name, cardCount },
      });
    });
  }

  async archivedCards(userId: string, boardId: string) {
    await this.access.board(userId, boardId);
    return this.prisma.card.findMany({
      where: { boardId, archivedAt: { not: null } },
      orderBy: { archivedAt: 'desc' },
      select: { ...cardSummarySelect, column: { select: { id: true, name: true } } },
    });
  }

  // ---- Columns ---------------------------------------------------------------

  async createColumn(ctx: Ctx, boardId: string, dto: ColumnDto) {
    const { board } = await this.access.boardForEdit(ctx.user.id, boardId);
    return this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, boardId);
      const count = await tx.column.count({ where: { boardId } });
      if (count >= 50) throw new BadRequestException('Tối đa 50 cột mỗi board');
      const col = await tx.column.create({ data: { boardId, name: dto.name, position: count } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'column.created', entityType: 'column', entityId: col.id,
        metadata: { boardId, name: col.name },
      });
      await ev.emit({ type: 'column.created', workspaceId: board.workspaceId, boardId, data: { columnId: col.id, name: col.name } });
      return { ...col, cards: [] };
    });
  }

  async renameColumn(ctx: Ctx, columnId: string, dto: ColumnDto) {
    const col = await this.findColumn(columnId);
    const { board } = await this.access.boardForEdit(ctx.user.id, col.boardId);
    return this.events.transaction(async (tx, ev) => {
      const updated = await tx.column.update({ where: { id: columnId }, data: { name: dto.name } });
      await ev.emit({ type: 'column.updated', workspaceId: board.workspaceId, boardId: board.id, data: { columnId, name: dto.name } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'column.updated', entityType: 'column', entityId: columnId,
        metadata: { boardId: board.id, name: { from: col.name, to: dto.name } },
      });
      return updated;
    });
  }

  /** Chỉ xóa được cột không còn thẻ đang hoạt động; thẻ đã lưu trữ được chuyển sang cột đầu tiên còn lại. */
  async removeColumn(ctx: Ctx, columnId: string) {
    const col = await this.findColumn(columnId);
    const { board } = await this.access.boardForEdit(ctx.user.id, col.boardId);
    await this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, board.id);
      await ev.emit({ type: 'column.deleted', workspaceId: board.workspaceId, boardId: board.id, data: { columnId } });
      const active = await tx.card.count({ where: { columnId, archivedAt: null } });
      if (active > 0) throw new ConflictException('Hãy chuyển hoặc lưu trữ các thẻ trước khi xóa cột');
      const archived = await tx.card.count({ where: { columnId } });
      if (archived > 0) {
        const other = await tx.column.findFirst({ where: { boardId: board.id, id: { not: columnId } }, orderBy: { position: 'asc' } });
        if (!other) throw new ConflictException('Không thể xóa cột cuối cùng khi còn thẻ đã lưu trữ');
        await tx.card.updateMany({ where: { columnId }, data: { columnId: other.id } });
      }
      await tx.column.delete({ where: { id: columnId } });
      await this.renumberColumns(tx, board.id);
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'column.deleted', entityType: 'column', entityId: columnId,
        metadata: { boardId: board.id, name: col.name },
      });
    });
  }

  async reorderColumns(ctx: Ctx, boardId: string, dto: ReorderColumnsDto) {
    const { board } = await this.access.boardForEdit(ctx.user.id, boardId);
    await this.events.transaction(async (tx, ev) => {
      await lockBoard(tx, boardId);
      await ev.emit({ type: 'column.reordered', workspaceId: board.workspaceId, boardId, data: { columnIds: dto.columnIds } });
      const cols = await tx.column.findMany({ where: { boardId }, orderBy: { position: 'asc' } });
      const ids = new Set(cols.map((c) => c.id));
      if (dto.columnIds.length !== ids.size || new Set(dto.columnIds).size !== ids.size || !dto.columnIds.every((id) => ids.has(id))) {
        throw new ConflictException('Danh sách cột đã thay đổi, hãy tải lại');
      }
      await Promise.all(dto.columnIds.map((id, position) => tx.column.update({ where: { id }, data: { position } })));
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'column.reordered', entityType: 'board', entityId: boardId,
        metadata: { from: cols.map((c) => c.name), to: dto.columnIds.map((id) => cols.find((c) => c.id === id)!.name) },
      });
    });
  }

  private async findColumn(id: string) {
    const col = await this.prisma.column.findUnique({ where: { id } });
    if (!col) throw new NotFoundException('Cột không tồn tại');
    return col;
  }

  private async renumberColumns(tx: Tx, boardId: string) {
    const cols = await tx.column.findMany({ where: { boardId }, orderBy: { position: 'asc' } });
    await Promise.all(cols.map((c, i) => (c.position === i ? null : tx.column.update({ where: { id: c.id }, data: { position: i } }))));
  }
}
