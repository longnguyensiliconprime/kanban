import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, Webhook } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
} from 'class-validator';
import { createHmac, randomUUID } from 'crypto';
import http from 'http';
import https from 'https';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { config } from '../common/config';
import { decrypt, encrypt, randomToken } from '../common/crypto';
import { Policy } from '../common/permissions';
import { Ctx } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { assertSafeHostLiteral, assertSafeWebhookUrl, safeLookup } from './ssrf';
import { WEBHOOK_EVENTS } from './webhook-events';

export class CreateWebhookDto {
  @IsString() @MaxLength(2000) url: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(WEBHOOK_EVENTS.length) @ArrayUnique() @IsIn(WEBHOOK_EVENTS, { each: true })
  events: string[];
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateWebhookDto {
  @IsOptional() @IsString() @MaxLength(2000) url?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(WEBHOOK_EVENTS.length) @ArrayUnique() @IsIn(WEBHOOK_EVENTS, { each: true })
  events?: string[];
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class DeliveriesQuery {
  @IsOptional() @IsUUID() cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export interface StagedEvent {
  id: string;
  type: string;
  workspaceId: string;
  occurredAt: string;
  actor: { id: string; email: string } | null;
  data: Record<string, unknown>;
}

interface DeliverJob { deliveryId: string }

const SIGNATURE_HEADER = 'X-TaskFlow-Signature';
const RESPONSE_BODY_LIMIT = 1024;
const SWEEP_MS = 120_000;

const view = (w: Webhook) => ({
  id: w.id, workspaceId: w.workspaceId, url: w.url, description: w.description, events: w.events, active: w.active,
  createdById: w.createdById, createdAt: w.createdAt, updatedAt: w.updatedAt,
});

/** Chữ ký: HMAC-SHA256(secret, `${t}.${body}`) — bên nhận kiểm tra cả t (chống replay). */
export const signPayload = (secret: string, t: number, body: string) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Webhooks');
  private sweep?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly queues: QueueService,
  ) {}

  onModuleInit() {
    this.queues.process<DeliverJob>('webhook', (job) => this.deliver(job.data.deliveryId, job.attemptsMade + 1), { concurrency: 10 });
    if (config.workersEnabled) {
      this.sweep = setInterval(() => this.requeueStale().catch((e) => this.log.warn(e.message)), SWEEP_MS);
      this.sweep.unref();
    }
  }

  onModuleDestroy() {
    if (this.sweep) clearInterval(this.sweep);
  }

  // ---- CRUD (Owner/Admin) ----------------------------------------------------

  async list(userId: string, workspaceId: string) {
    await this.assertManager(userId, workspaceId);
    const hooks = await this.prisma.webhook.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });
    const stats = await this.prisma.webhookDelivery.groupBy({
      by: ['webhookId', 'status'], where: { webhookId: { in: hooks.map((h) => h.id) } }, _count: true,
    });
    return hooks.map((h) => ({
      ...view(h),
      stats: Object.fromEntries(stats.filter((s) => s.webhookId === h.id).map((s) => [s.status, s._count])),
    }));
  }

  async get(userId: string, id: string) {
    const { hook } = await this.load(userId, id);
    return view(hook);
  }

  /** Secret chỉ trả về một lần khi tạo (và khi đổi secret). */
  async create(ctx: Ctx, workspaceId: string, dto: CreateWebhookDto) {
    await this.assertManager(ctx.user.id, workspaceId);
    const url = await assertSafeWebhookUrl(dto.url);
    const count = await this.prisma.webhook.count({ where: { workspaceId } });
    if (count >= config.webhooksPerWorkspace) throw new BadRequestException(`Tối đa ${config.webhooksPerWorkspace} webhook mỗi workspace`);
    const secret = `whsec_${randomToken(32)}`;
    return this.prisma.$transaction(async (tx) => {
      const hook = await tx.webhook.create({
        data: {
          workspaceId, url, events: dto.events, description: dto.description ?? '', active: dto.active ?? true,
          secretEncrypted: encrypt(secret), createdById: ctx.user.id,
        },
      });
      await this.audit.log(tx, ctx, {
        workspaceId, action: 'webhook.created', entityType: 'webhook', entityId: hook.id,
        metadata: { url: hook.url, events: hook.events, active: hook.active },
      });
      return { ...view(hook), secret };
    });
  }

  async update(ctx: Ctx, id: string, dto: UpdateWebhookDto) {
    const { hook } = await this.load(ctx.user.id, id);
    const data: Prisma.WebhookUpdateInput = {};
    const changes: Record<string, unknown> = {};
    if (dto.url !== undefined) {
      const url = await assertSafeWebhookUrl(dto.url);
      if (url !== hook.url) { data.url = url; changes.url = { from: hook.url, to: url }; }
    }
    if (dto.events !== undefined && [...dto.events].sort().join() !== [...hook.events].sort().join()) {
      data.events = dto.events; changes.events = { from: hook.events, to: dto.events };
    }
    if (dto.description !== undefined && dto.description !== hook.description) {
      data.description = dto.description; changes.description = { changed: true };
    }
    if (dto.active !== undefined && dto.active !== hook.active) {
      data.active = dto.active; changes.active = { from: hook.active, to: dto.active };
      // Người bật lại webhook trở thành người chịu trách nhiệm (nếu họ mất quyền Admin, webhook lại bị tắt).
      if (dto.active && hook.createdById !== ctx.user.id) {
        data.createdBy = { connect: { id: ctx.user.id } };
        changes.createdById = { from: hook.createdById, to: ctx.user.id };
      }
    }
    if (!Object.keys(changes).length) return view(hook);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.webhook.update({ where: { id }, data });
      await this.audit.log(tx, ctx, {
        workspaceId: hook.workspaceId, action: 'webhook.updated', entityType: 'webhook', entityId: id,
        metadata: changes as Prisma.InputJsonValue,
      });
      return view(updated);
    });
  }

  async remove(ctx: Ctx, id: string) {
    const { hook } = await this.load(ctx.user.id, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.webhook.delete({ where: { id } });
      await this.audit.log(tx, ctx, {
        workspaceId: hook.workspaceId, action: 'webhook.deleted', entityType: 'webhook', entityId: id, metadata: { url: hook.url },
      });
    });
  }

  async rotateSecret(ctx: Ctx, id: string) {
    const { hook } = await this.load(ctx.user.id, id);
    const secret = `whsec_${randomToken(32)}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.webhook.update({ where: { id }, data: { secretEncrypted: encrypt(secret) } });
      await this.audit.log(tx, ctx, { workspaceId: hook.workspaceId, action: 'webhook.secret_rotated', entityType: 'webhook', entityId: id });
    });
    return { secret };
  }

  /** Gửi thử sự kiện `webhook.ping` (kể cả khi webhook đang tắt). */
  async ping(ctx: Ctx, id: string) {
    const { hook } = await this.load(ctx.user.id, id);
    const event: StagedEvent = {
      id: randomUUID(), type: 'webhook.ping', workspaceId: hook.workspaceId, occurredAt: new Date().toISOString(),
      actor: { id: ctx.user.id, email: ctx.user.email }, data: { webhookId: hook.id },
    };
    const d = await this.prisma.webhookDelivery.create({
      data: { webhookId: hook.id, event: event.type, payload: event as unknown as Prisma.InputJsonValue },
    });
    await this.dispatch([d.id]);
    return this.deliveryView(d);
  }

  async deliveries(userId: string, id: string, q: DeliveriesQuery) {
    await this.load(userId, id);
    const limit = q.limit ?? 30;
    const items = await this.prisma.webhookDelivery.findMany({
      where: { webhookId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const hasMore = items.length > limit;
    if (hasMore) items.pop();
    return { items: items.map((d) => this.deliveryView(d)), nextCursor: hasMore ? items[items.length - 1].id : null };
  }

  async redeliver(ctx: Ctx, deliveryId: string) {
    const orig = await this.prisma.webhookDelivery.findUnique({ where: { id: deliveryId } });
    if (!orig) throw new NotFoundException('Lần gửi không tồn tại');
    const { hook } = await this.load(ctx.user.id, orig.webhookId);
    const d = await this.prisma.$transaction(async (tx) => {
      const created = await tx.webhookDelivery.create({
        data: { webhookId: hook.id, event: orig.event, payload: orig.payload as Prisma.InputJsonValue, redeliveryOfId: orig.id },
      });
      await this.audit.log(tx, ctx, {
        workspaceId: hook.workspaceId, action: 'webhook.redelivered', entityType: 'webhook', entityId: hook.id,
        metadata: { deliveryId: orig.id, event: orig.event },
      });
      return created;
    });
    await this.dispatch([d.id]);
    return this.deliveryView(d);
  }

  /**
   * Người tạo webhook mất quyền Admin (bị hạ vai trò, bị xóa, tự rời): tắt các webhook họ tạo, để URL
   * của họ không tiếp tục nhận dữ liệu workspace. Admin khác có thể bật lại (và khi đó thành người chịu trách nhiệm).
   */
  async disableForCreator(tx: Tx, ctx: Ctx, workspaceId: string, userId: string, reason: string) {
    const hooks = await tx.webhook.findMany({ where: { workspaceId, createdById: userId, active: true } });
    if (!hooks.length) return;
    await tx.webhook.updateMany({ where: { id: { in: hooks.map((h) => h.id) } }, data: { active: false } });
    for (const h of hooks) {
      await this.audit.log(tx, ctx, {
        workspaceId, action: 'webhook.updated', entityType: 'webhook', entityId: h.id,
        metadata: { url: h.url, active: { from: true, to: false }, reason },
      });
    }
  }

  // ---- Outbox: tạo delivery trong transaction, đưa vào hàng đợi sau commit ------

  async stage(tx: Tx, event: StagedEvent): Promise<string[]> {
    const hooks = await tx.webhook.findMany({
      where: { workspaceId: event.workspaceId, active: true, events: { has: event.type } }, select: { id: true },
    });
    if (!hooks.length) return [];
    const rows = hooks.map((h) => ({
      id: randomUUID(), webhookId: h.id, event: event.type, payload: event as unknown as Prisma.InputJsonValue,
    }));
    await tx.webhookDelivery.createMany({ data: rows });
    return rows.map((r) => r.id);
  }

  async dispatch(ids: string[]) {
    await Promise.all(ids.map((id) => this.queues.add<DeliverJob>('webhook', 'deliver', { deliveryId: id }, {
      jobId: id, attempts: config.webhookMaxAttempts, backoff: { type: 'exponential', delay: config.webhookBackoffMs },
    })));
  }

  /** Worker: gửi một lần; lỗi → ném lỗi để BullMQ thử lại theo backoff. */
  async deliver(deliveryId: string, attempt: number) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { webhook: true } });
    if (!d || d.status !== 'PENDING') return;
    if (!d.webhook.active && d.event !== 'webhook.ping') {
      await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', error: 'Webhook đang tắt', lastAttemptAt: new Date() } });
      return;
    }
    const body = JSON.stringify(d.payload);
    const t = Math.floor(Date.now() / 1000);
    const started = Date.now();
    let status: number | undefined;
    let resBody: string | undefined;
    let error: string | undefined;
    try {
      const r = await this.post(d.webhook.url, body, {
        'Content-Type': 'application/json',
        'User-Agent': 'TaskFlow-Webhook/1.0',
        'X-TaskFlow-Event': d.event,
        'X-TaskFlow-Delivery': d.id,
        [SIGNATURE_HEADER]: signPayload(decrypt(d.webhook.secretEncrypted), t, body),
      });
      status = r.status;
      resBody = r.body;
      if (status < 200 || status >= 300) error = `HTTP ${status}`;
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
    }
    const ok = !error;
    const final = ok || attempt >= config.webhookMaxAttempts;
    await this.prisma.webhookDelivery.update({
      where: { id: d.id },
      data: {
        attempts: attempt, lastAttemptAt: new Date(), durationMs: Date.now() - started,
        responseStatus: status ?? null, responseBody: resBody ?? null, error: error ?? null,
        status: ok ? 'SUCCESS' : final ? 'FAILED' : 'PENDING',
        nextAttemptAt: final ? null : new Date(Date.now() + config.webhookBackoffMs * 2 ** (attempt - 1)),
      },
    });
    if (!ok && !final) throw new Error(error);
  }

  // ---------------------------------------------------------------------------

  private post(url: string, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
    const u = new URL(url);
    assertSafeHostLiteral(u.hostname);
    const mod = u.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = mod.request(u, {
        method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        lookup: safeLookup, timeout: config.webhookTimeoutMs,
      }, (res) => {
        // Không theo redirect; chỉ đọc tối đa 1 KB phản hồi.
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          if (size < RESPONSE_BODY_LIMIT) chunks.push(c.subarray(0, RESPONSE_BODY_LIMIT - size));
          size += c.length;
          if (size >= RESPONSE_BODY_LIMIT) res.destroy();
        });
        const done = () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      });
      // `timeout` chỉ là thời gian chờ khi socket im lặng → thêm hạn chót tổng để bên nhận "nhỏ giọt" không giữ worker.
      const deadline = setTimeout(() => req.destroy(new Error('Hết thời gian chờ')), config.webhookTimeoutMs);
      req.on('close', () => clearTimeout(deadline));
      req.on('timeout', () => req.destroy(new Error('Hết thời gian chờ')));
      req.on('error', reject);
      req.end(body);
    });
  }

  /** Lưới an toàn của outbox: delivery chưa từng được gửi (vd. tiến trình dừng ngay sau commit). */
  private async requeueStale() {
    const stale = await this.prisma.webhookDelivery.findMany({
      where: { status: 'PENDING', attempts: 0, createdAt: { lt: new Date(Date.now() - SWEEP_MS) } },
      select: { id: true }, take: 200,
    });
    if (stale.length) await this.dispatch(stale.map((s) => s.id));
  }

  private deliveryView(d: Prisma.WebhookDeliveryGetPayload<object>) {
    return {
      id: d.id, event: d.event, status: d.status, attempts: d.attempts, responseStatus: d.responseStatus,
      responseBody: d.responseBody, error: d.error, durationMs: d.durationMs, createdAt: d.createdAt,
      lastAttemptAt: d.lastAttemptAt, nextAttemptAt: d.nextAttemptAt, redeliveryOfId: d.redeliveryOfId, payload: d.payload,
    };
  }

  private async assertManager(userId: string, workspaceId: string) {
    const m = await this.access.membership(userId, workspaceId);
    if (!Policy.manageWebhooks(m.role)) throw new ForbiddenException('Chỉ Owner/Admin được quản lý webhook');
    return m;
  }

  /** Webhook của workspace mà người dùng không thuộc → 404; thuộc nhưng không phải Admin+ → 403. */
  private async load(userId: string, id: string) {
    const hook = await this.prisma.webhook.findUnique({ where: { id } });
    if (!hook) throw new NotFoundException('Webhook không tồn tại');
    const m = await this.access.membership(userId, hook.workspaceId).catch(() => {
      throw new NotFoundException('Webhook không tồn tại');
    });
    if (!Policy.manageWebhooks(m.role)) throw new ForbiddenException('Chỉ Owner/Admin được quản lý webhook');
    return { hook, membership: m };
  }
}
