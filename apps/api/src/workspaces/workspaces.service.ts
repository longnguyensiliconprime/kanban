import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AccessService, assertTokenWriteAllowed } from '../common/access.service';
import { EventsService } from '../events/events.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { WebhooksService } from '../webhooks/webhooks.service';
import { atLeast, Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { ChangeRoleDto, CreateWorkspaceDto, UpdateWorkspaceDto } from './dto/workspace.dto';

const memberSelect = {
  userId: true,
  role: true,
  createdAt: true,
  user: { select: { id: true, name: true, email: true } },
} as const;

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly events: EventsService,
    private readonly attachments: AttachmentsService,
    private readonly realtime: RealtimeGateway,
    private readonly webhooks: WebhooksService,
  ) {}

  async list(userId: string) {
    const ms = await this.prisma.membership.findMany({
      where: { userId },
      include: { workspace: { include: { _count: { select: { memberships: true } } } } },
      orderBy: { workspace: { name: 'asc' } },
    });
    return ms.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      role: m.role,
      memberCount: m.workspace._count.memberships,
    }));
  }

  async get(userId: string, workspaceId: string) {
    const m = await this.access.membership(userId, workspaceId);
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    return { id: ws.id, name: ws.name, createdAt: ws.createdAt, role: m.role };
  }

  async create(ctx: Ctx, dto: CreateWorkspaceDto) {
    return this.prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({
        data: { name: dto.name, memberships: { create: { userId: ctx.user.id, role: 'OWNER' } } },
      });
      await this.audit.log(tx, ctx, {
        workspaceId: ws.id,
        action: 'workspace.created',
        entityType: 'workspace',
        entityId: ws.id,
        metadata: { name: ws.name },
      });
      return { id: ws.id, name: ws.name, role: 'OWNER' as Role };
    });
  }

  async rename(ctx: Ctx, workspaceId: string, dto: UpdateWorkspaceDto) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.renameWorkspace(m.role)) throw new ForbiddenException('Không đủ quyền');
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
      const ws = await tx.workspace.update({ where: { id: workspaceId }, data: { name: dto.name } });
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'workspace.updated',
        entityType: 'workspace',
        entityId: workspaceId,
        metadata: { name: { from: before.name, to: ws.name } },
      });
      return { id: ws.id, name: ws.name, role: m.role };
    });
  }

  async remove(ctx: Ctx, workspaceId: string, confirmName: string) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.deleteWorkspace(m.role)) throw new ForbiddenException('Chỉ Owner được xóa workspace');
    await this.events.transaction(async (tx, ev) => {
      const ws = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
      if (ws.name !== confirmName) throw new BadRequestException('Tên xác nhận không khớp');
      const boards = await tx.board.findMany({ where: { workspaceId }, select: { id: true } });
      const keys = await this.attachments.keysFor(tx, { workspaceId });
      await tx.workspace.delete({ where: { id: workspaceId } });
      ev.afterCommit(() => this.attachments.deleteFiles(keys));
      ev.afterCommit(() => boards.forEach((b) => this.realtime.closeBoard(b.id)));
      // Audit log không có FK nên vẫn còn lại sau khi workspace bị xóa.
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'workspace.deleted',
        entityType: 'workspace',
        entityId: workspaceId,
        metadata: { name: ws.name },
      });
    });
  }

  async members(userId: string, workspaceId: string) {
    await this.access.membership(userId, workspaceId);
    const ms = await this.prisma.membership.findMany({
      where: { workspaceId },
      select: memberSelect,
      orderBy: { createdAt: 'asc' },
    });
    return ms.map((m) => ({ ...m.user, role: m.role, joinedAt: m.createdAt }));
  }

  async changeRole(ctx: Ctx, workspaceId: string, targetUserId: string, dto: ChangeRoleDto) {
    return this.events.transaction(async (tx, ev) => {
      const { actor, target } = await this.pair(tx, ctx.user.id, workspaceId, targetUserId);
      if (!Policy.canChangeRole(actor.role, actor.userId, target.role, target.userId, dto.role)) {
        throw new ForbiddenException('Không đủ quyền đổi vai trò này');
      }
      if (target.role === dto.role) return { userId: targetUserId, role: dto.role };
      await tx.membership.update({ where: { id: target.id }, data: { role: dto.role } });
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'member.role_changed',
        entityType: 'membership',
        entityId: targetUserId,
        metadata: { from: target.role, to: dto.role },
      });
      if (!atLeast(dto.role, 'ADMIN')) await this.webhooks.disableForCreator(tx, ctx, workspaceId, targetUserId, 'creator_demoted');
      await ev.emit({ type: 'member.role_changed', workspaceId, data: { userId: targetUserId, from: target.role, to: dto.role } });
      ev.afterCommit(() => this.realtime.revalidateWorkspace(workspaceId));
      return { userId: targetUserId, role: dto.role };
    });
  }

  async removeMember(ctx: Ctx, workspaceId: string, targetUserId: string) {
    await this.events.transaction(async (tx, ev) => {
      const { actor, target } = await this.pair(tx, ctx.user.id, workspaceId, targetUserId);
      if (!Policy.canRemoveMember(actor.role, actor.userId, target.role, target.userId)) {
        throw new ForbiddenException('Không đủ quyền xóa thành viên này');
      }
      await this.detach(tx, workspaceId, targetUserId);
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'member.removed',
        entityType: 'membership',
        entityId: targetUserId,
        metadata: { role: target.role },
      });
      await this.webhooks.disableForCreator(tx, ctx, workspaceId, targetUserId, 'creator_removed');
      await ev.emit({ type: 'member.removed', workspaceId, data: { userId: targetUserId, role: target.role } });
      ev.afterCommit(() => this.realtime.revalidateWorkspace(workspaceId));
    });
  }

  async leave(ctx: Ctx, workspaceId: string) {
    await this.events.transaction(async (tx, ev) => {
      const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: ctx.user.id } } });
      if (!m) throw new NotFoundException('Workspace không tồn tại');
      assertTokenWriteAllowed(m);
      if (!Policy.leaveWorkspace(m.role)) {
        throw new BadRequestException('Owner phải chuyển quyền sở hữu trước khi rời workspace');
      }
      await this.detach(tx, workspaceId, ctx.user.id);
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'member.left',
        entityType: 'membership',
        entityId: ctx.user.id,
        metadata: { role: m.role },
      });
      await this.webhooks.disableForCreator(tx, ctx, workspaceId, ctx.user.id, 'creator_left');
      await ev.emit({ type: 'member.left', workspaceId, data: { userId: ctx.user.id, role: m.role } });
      ev.afterCommit(() => this.realtime.revalidateWorkspace(workspaceId));
    });
  }

  /** Owner cũ trở thành Admin. Thứ tự update quan trọng vì partial unique index chỉ cho phép 1 OWNER. */
  async transferOwnership(ctx: Ctx, workspaceId: string, targetUserId: string) {
    await this.events.transaction(async (tx, ev) => {
      const { actor, target } = await this.pair(tx, ctx.user.id, workspaceId, targetUserId);
      if (!Policy.transferOwnership(actor.role)) throw new ForbiddenException('Chỉ Owner được chuyển quyền sở hữu');
      if (actor.userId === target.userId) throw new BadRequestException('Bạn đã là Owner');
      await tx.membership.update({ where: { id: actor.id }, data: { role: 'ADMIN' } });
      await tx.membership.update({ where: { id: target.id }, data: { role: 'OWNER' } });
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'workspace.ownership_transferred',
        entityType: 'workspace',
        entityId: workspaceId,
        metadata: { from: actor.userId, to: target.userId, previousTargetRole: target.role },
      });
      await ev.emit({ type: 'member.role_changed', workspaceId, data: { userId: actor.userId, from: 'OWNER', to: 'ADMIN' } });
      await ev.emit({ type: 'member.role_changed', workspaceId, data: { userId: target.userId, from: target.role, to: 'OWNER' } });
    });
  }

  // ---------------------------------------------------------------------------

  /** Đọc membership của actor và target trong cùng giao dịch, khóa hàng để tránh race. */
  private async pair(tx: Tx, actorId: string, workspaceId: string, targetUserId: string) {
    await tx.$queryRaw`SELECT id FROM "Membership" WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const actor = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } } });
    if (!actor) throw new NotFoundException('Workspace không tồn tại');
    const target = await tx.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    });
    if (!target) throw new NotFoundException('Thành viên không tồn tại');
    return { actor, target };
  }

  /** Gỡ thành viên: bỏ phân công thẻ của họ trong workspace rồi xóa membership. */
  private async detach(tx: Tx, workspaceId: string, userId: string) {
    await tx.card.updateMany({ where: { assigneeId: userId, board: { workspaceId } }, data: { assigneeId: null } });
    await tx.membership.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
  }

}
