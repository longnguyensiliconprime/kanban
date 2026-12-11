import { Injectable } from '@nestjs/common';
import { AuditCategory, Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { AnonCtx, Ctx } from '../common/request-context';

export interface AuditEntry {
  workspaceId?: string | null;
  category?: AuditCategory;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

/** Các action được xếp vào nhóm SECURITY (mặc định DATA). */
const SECURITY_PREFIXES = ['auth.', 'member.', 'invite.', 'workspace.ownership', 'workspace.deleted', 'webhook.', 'token.'];

export interface AuditQuery {
  action?: string;
  category?: AuditCategory;
  actorId?: string;
  entityType?: string;
  entityId?: string;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit?: number;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ghi audit log. Truyền `tx` để bản ghi nằm trong cùng giao dịch với thay đổi dữ liệu:
   * nếu thay đổi rollback thì log cũng rollback, và ngược lại.
   */
  async log(
    tx: Tx | PrismaService,
    ctx: Ctx | (AnonCtx & { user?: { id: string; email: string; tokenId?: string } }),
    entry: AuditEntry,
  ) {
    const category =
      entry.category ?? (SECURITY_PREFIXES.some((p) => entry.action.startsWith(p)) ? 'SECURITY' : 'DATA');
    await tx.auditLog.create({
      data: {
        workspaceId: entry.workspaceId ?? null,
        actorId: ctx.user?.id ?? null,
        actorLabel: ctx.user?.email ?? null,
        category,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        metadata: entry.metadata,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        apiTokenId: ctx.user?.tokenId ?? null,
      },
    });
  }

  async query(where: Prisma.AuditLogWhereInput, q: AuditQuery) {
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
    const filters: Prisma.AuditLogWhereInput = {
      ...where,
      ...(q.action && { action: { startsWith: q.action } }),
      ...(q.category && { category: q.category }),
      ...(q.actorId && { actorId: q.actorId }),
      ...(q.entityType && { entityType: q.entityType }),
      ...(q.entityId && { entityId: q.entityId }),
      ...((q.from || q.to) && { createdAt: { ...(q.from && { gte: q.from }), ...(q.to && { lte: q.to }) } }),
    };
    const items = await this.prisma.auditLog.findMany({
      where: filters,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const hasMore = items.length > limit;
    if (hasMore) items.pop();
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  }
}
