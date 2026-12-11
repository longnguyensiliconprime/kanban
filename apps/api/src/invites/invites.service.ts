import { ForbiddenException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { randomToken, sha256 } from '../common/crypto';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateInviteDto } from '../workspaces/dto/workspace.dto';

/**
 * Link mời: token ngẫu nhiên 256-bit, DB chỉ lưu hash SHA-256. Token chỉ trả về một lần
 * khi tạo; quản trị viên tự sao chép và gửi thủ công.
 */
@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly events: EventsService,
  ) {}

  async list(userId: string, workspaceId: string) {
    const m = await this.access.membership(userId, workspaceId);
    if (!Policy.manageInvites(m.role)) throw new ForbiddenException('Không đủ quyền');
    return this.prisma.invite.findMany({
      where: { workspaceId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: {
        id: true, role: true, expiresAt: true, maxUses: true, uses: true, createdAt: true,
        createdBy: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(ctx: Ctx, workspaceId: string, dto: CreateInviteDto) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.manageInvites(m.role) || !Policy.canGrantRole(m.role, dto.role)) {
      throw new ForbiddenException('Không đủ quyền mời với vai trò này');
    }
    const token = randomToken();
    const expiresAt = new Date(Date.now() + (dto.expiresInDays ?? 7) * 86_400_000);
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.invite.create({
        data: { workspaceId, tokenHash: sha256(token), role: dto.role, createdById: ctx.user.id, expiresAt, maxUses: dto.maxUses },
      });
      await this.audit.log(tx, ctx, {
        workspaceId,
        action: 'invite.created',
        entityType: 'invite',
        entityId: inv.id,
        metadata: { role: inv.role, expiresAt: inv.expiresAt.toISOString(), maxUses: inv.maxUses },
      });
      return { id: inv.id, role: inv.role, expiresAt: inv.expiresAt, maxUses: inv.maxUses, uses: 0, token };
    });
  }

  async revoke(ctx: Ctx, workspaceId: string, inviteId: string) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.manageInvites(m.role)) throw new ForbiddenException('Không đủ quyền');
    await this.prisma.$transaction(async (tx) => {
      const inv = await tx.invite.findFirst({ where: { id: inviteId, workspaceId, revokedAt: null } });
      if (!inv) throw new NotFoundException('Link mời không tồn tại');
      // Admin không thu hồi được link mời Admin do Owner tạo.
      if (!Policy.canGrantRole(m.role, inv.role)) throw new ForbiddenException('Không đủ quyền');
      await tx.invite.update({ where: { id: inv.id }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, ctx, { workspaceId, action: 'invite.revoked', entityType: 'invite', entityId: inv.id });
    });
  }

  /** Xem trước link mời (công khai): chỉ tên workspace + vai trò. */
  async preview(token: string) {
    const inv = await this.prisma.invite.findUnique({
      where: { tokenHash: sha256(token) },
      include: { workspace: { select: { id: true, name: true } } },
    });
    if (!inv) throw new NotFoundException('Link mời không hợp lệ');
    return {
      workspace: inv.workspace,
      role: inv.role,
      valid: this.isUsable(inv),
      expiresAt: inv.expiresAt,
    };
  }

  async accept(ctx: Ctx, token: string) {
    return this.events.transaction(async (tx, ev) => {
      const inv = await tx.invite.findUnique({ where: { tokenHash: sha256(token) } });
      if (!inv) throw new NotFoundException('Link mời không hợp lệ');
      const existing = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId: ctx.user.id } },
      });
      if (existing) return { workspaceId: inv.workspaceId, role: existing.role, alreadyMember: true };
      // Tăng lượt dùng nguyên tử: chặn vượt maxUses khi nhiều người nhận cùng lúc.
      const n = await tx.$executeRaw`
        UPDATE "Invite" SET uses = uses + 1
        WHERE id = ${inv.id} AND "revokedAt" IS NULL AND "expiresAt" > now()
          AND ("maxUses" IS NULL OR uses < "maxUses")`;
      if (n !== 1) throw new GoneException('Link mời đã hết hạn hoặc bị thu hồi');
      await tx.membership.create({ data: { workspaceId: inv.workspaceId, userId: ctx.user.id, role: inv.role } });
      await this.audit.log(tx, ctx, {
        workspaceId: inv.workspaceId,
        action: 'member.joined',
        entityType: 'membership',
        entityId: ctx.user.id,
        metadata: { role: inv.role, inviteId: inv.id },
      });
      await ev.emit({ type: 'member.joined', workspaceId: inv.workspaceId, data: { userId: ctx.user.id, email: ctx.user.email, role: inv.role } });
      return { workspaceId: inv.workspaceId, role: inv.role, alreadyMember: false };
    });
  }

  private isUsable(inv: { revokedAt: Date | null; expiresAt: Date; maxUses: number | null; uses: number }) {
    return !inv.revokedAt && inv.expiresAt > new Date() && (inv.maxUses == null || inv.uses < inv.maxUses);
  }
}
