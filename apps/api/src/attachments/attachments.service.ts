import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit,
  PayloadTooLargeException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { unlink } from 'fs/promises';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { config } from '../common/config';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { EventsService } from '../events/events.service';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { detectType, PREVIEWABLE, sanitizeFilename } from './file-types';
import { FileStorage } from './storage';

export interface UploadedTemp { path: string; originalname: string; size: number }

const uploaderBrief = { select: { id: true, name: true } } as const;
const ORPHAN_GRACE_MS = 60 * 60_000;

@Injectable()
export class AttachmentsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Attachments');
  private sweep?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly events: EventsService,
    private readonly storage: FileStorage,
  ) {}

  async onModuleInit() {
    await this.storage.ensureDirs();
    if (config.workersEnabled) {
      this.sweep = setInterval(() => this.sweepOrphans().catch((e) => this.log.warn(e.message)), ORPHAN_GRACE_MS);
      this.sweep.unref();
    }
  }

  onModuleDestroy() {
    if (this.sweep) clearInterval(this.sweep);
  }

  /** Kiểm tra quyền TRƯỚC khi nhận dữ liệu tải lên (gọi từ interceptor). */
  async assertCanUpload(userId: string, cardId: string) {
    const r = await this.access.card(userId, cardId);
    if (!Policy.uploadAttachment(r.membership.role)) throw new ForbiddenException('Viewer không thể tải tệp lên');
    if (r.board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    if (r.card.archivedAt) throw new ForbiddenException('Thẻ đã được lưu trữ');
    return r;
  }

  async upload(ctx: Ctx, cardId: string, files: UploadedTemp[]) {
    try {
      if (!files.length) throw new BadRequestException('Chưa chọn tệp');
      const { card, board } = await this.assertCanUpload(ctx.user.id, cardId);
      const allowed = config.allowedExtensions;
      const prepared: { file: UploadedTemp; filename: string; mime: string; key: string }[] = [];
      for (const f of files) {
        const filename = sanitizeFilename(Buffer.from(f.originalname, 'latin1').toString('utf8'));
        const mime = await detectType(f.path, filename, allowed);
        if (!mime) {
          throw new UnsupportedMediaTypeException(`Loại tệp không được phép hoặc nội dung không khớp đuôi tệp: ${filename}`);
        }
        prepared.push({ file: f, filename, mime, key: `${board.workspaceId}/${randomUUID()}` });
      }
      const total = files.reduce((s, f) => s + f.size, 0);
      for (const p of prepared) await this.storage.putFromTemp(p.key, p.file.path);
      try {
        return await this.events.transaction(async (tx, ev) => {
          // Khóa hàng workspace: các lần tải lên song song không thể cùng vượt hạn mức.
          await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${board.workspaceId} FOR UPDATE`;
          const used = await this.usedBytes(tx, board.workspaceId);
          if (used + total > config.workspaceQuotaBytes) {
            throw new PayloadTooLargeException('Workspace đã dùng hết dung lượng lưu trữ cho tệp đính kèm');
          }
          const created = [];
          for (const p of prepared) {
            const a = await tx.attachment.create({
              data: {
                workspaceId: board.workspaceId, boardId: board.id, cardId: card.id, uploaderId: ctx.user.id,
                filename: p.filename, mimeType: p.mime, size: p.file.size, storageKey: p.key,
              },
              include: { uploader: uploaderBrief },
            });
            await this.audit.log(tx, ctx, {
              workspaceId: board.workspaceId, action: 'attachment.uploaded', entityType: 'attachment', entityId: a.id,
              metadata: { boardId: board.id, cardId: card.id, title: card.title, filename: a.filename, size: a.size },
            });
            created.push(this.view(a, true));
          }
          await ev.emit({
            type: 'attachment.uploaded', workspaceId: board.workspaceId, boardId: board.id,
            data: { cardId: card.id, attachmentIds: created.map((a) => a.id) },
          });
          return created;
        });
      } catch (e) {
        await this.storage.delete(prepared.map((p) => p.key)).catch(() => undefined);
        throw e;
      }
    } finally {
      await Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
    }
  }

  async list(userId: string, cardId: string) {
    const { membership } = await this.access.card(userId, cardId);
    const items = await this.prisma.attachment.findMany({
      where: { cardId }, orderBy: { createdAt: 'asc' }, include: { uploader: uploaderBrief },
    });
    return items.map((a) => this.view(a, Policy.canDeleteAttachment(membership.role, userId, a)));
  }

  /** Quyền tải về = quyền xem board chứa thẻ (board riêng tư → chỉ người được xem). */
  async open(userId: string, id: string) {
    const a = await this.prisma.attachment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Tệp không tồn tại');
    await this.access.card(userId, a.cardId);
    return { attachment: a, stream: this.storage.stream(a.storageKey), previewable: PREVIEWABLE.has(a.mimeType) };
  }

  async remove(ctx: Ctx, id: string) {
    const a = await this.prisma.attachment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Tệp không tồn tại');
    const { board, membership, card } = await this.access.card(ctx.user.id, a.cardId);
    if (!Policy.canDeleteAttachment(membership.role, ctx.user.id, a)) {
      throw new ForbiddenException('Bạn chỉ được xóa tệp do mình tải lên');
    }
    if (board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    await this.events.transaction(async (tx, ev) => {
      await tx.attachment.delete({ where: { id } });
      await this.audit.log(tx, ctx, {
        workspaceId: board.workspaceId, action: 'attachment.deleted', entityType: 'attachment', entityId: id,
        metadata: { boardId: board.id, cardId: card.id, title: card.title, filename: a.filename, size: a.size, uploaderId: a.uploaderId },
      });
      await ev.emit({ type: 'attachment.deleted', workspaceId: board.workspaceId, boardId: board.id, data: { cardId: card.id, attachmentId: id } });
      ev.afterCommit(() => this.storage.delete([a.storageKey]));
    });
  }

  async usage(userId: string, workspaceId: string) {
    await this.access.membership(userId, workspaceId);
    return {
      usedBytes: await this.usedBytes(this.prisma, workspaceId),
      quotaBytes: config.workspaceQuotaBytes,
      maxFileBytes: config.maxFileBytes,
      maxFiles: config.maxFilesPerUpload,
      allowedExtensions: config.allowedExtensions,
    };
  }

  /** Lấy storageKey của các tệp sắp bị xóa theo (thẻ/board/workspace) — gọi trong transaction trước khi xóa. */
  async keysFor(tx: Tx, where: Prisma.AttachmentWhereInput) {
    const rows = await tx.attachment.findMany({ where, select: { storageKey: true } });
    return rows.map((r) => r.storageKey);
  }

  deleteFiles(keys: string[]) {
    return keys.length ? this.storage.delete(keys) : Promise.resolve();
  }

  /** Dọn tệp không còn bản ghi (tiến trình dừng giữa chừng, lỗi xóa…) và tệp tạm cũ. */
  async sweepOrphans() {
    await this.storage.cleanTmp(ORPHAN_GRACE_MS);
    let batch: string[] = [];
    let removed = 0;
    const flush = async () => {
      const found = await this.prisma.attachment.findMany({ where: { storageKey: { in: batch } }, select: { storageKey: true } });
      const keep = new Set(found.map((f) => f.storageKey));
      const orphans = batch.filter((k) => !keep.has(k));
      await this.storage.delete(orphans);
      removed += orphans.length;
      batch = [];
    };
    for await (const f of this.storage.list()) {
      if (Date.now() - f.mtime.getTime() < ORPHAN_GRACE_MS) continue;
      batch.push(f.key);
      if (batch.length >= 500) await flush();
    }
    if (batch.length) await flush();
    if (removed) this.log.log(`Đã dọn ${removed} tệp mồ côi`);
    return removed;
  }

  private async usedBytes(tx: Tx | PrismaService, workspaceId: string) {
    const r = await tx.attachment.aggregate({ where: { workspaceId }, _sum: { size: true } });
    return r._sum.size ?? 0;
  }

  private view(a: Prisma.AttachmentGetPayload<object> & { uploader?: { id: string; name: string } }, canDelete: boolean) {
    return {
      id: a.id, cardId: a.cardId, filename: a.filename, mimeType: a.mimeType, size: a.size, createdAt: a.createdAt,
      uploaderId: a.uploaderId, uploader: a.uploader, previewable: PREVIEWABLE.has(a.mimeType), canDelete,
    };
  }
}
