import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { currentRequest } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { BoardEventMessage, RealtimeGateway } from '../realtime/realtime.gateway';
import { isWebhookEvent } from '../webhooks/webhook-events';
import { WebhooksService } from '../webhooks/webhooks.service';

export interface DomainEvent {
  type: string;
  workspaceId: string;
  /** Có boardId → phát real-time tới phòng board. */
  boardId?: string;
  data: Record<string, unknown>;
}

export interface TxEvents {
  /** Ghi nhận sự kiện: webhook delivery được tạo NGAY trong transaction (outbox), real-time phát sau commit. */
  emit(e: DomainEvent): Promise<void>;
  /** Việc làm sau khi commit thành công (xóa tệp, ngắt socket…). Lỗi chỉ được ghi log. */
  afterCommit(fn: () => unknown): void;
}

/**
 * Điểm duy nhất để thay đổi dữ liệu có phát sự kiện. Thay cho `prisma.$transaction`:
 * transaction rollback → không webhook, không real-time; commit → phát đủ.
 */
@Injectable()
export class EventsService {
  private readonly log = new Logger('Events');

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhooksService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async transaction<T>(fn: (tx: Tx, ev: TxEvents) => Promise<T>): Promise<T> {
    const store = currentRequest();
    const actor = store?.user ? { id: store.user.id, email: store.user.email } : null;
    const deliveries: string[] = [];
    const messages: BoardEventMessage[] = [];
    const after: (() => unknown)[] = [];

    const result = await this.prisma.$transaction(async (tx) =>
      fn(tx, {
        emit: async (e) => {
          const at = new Date().toISOString();
          if (isWebhookEvent(e.type)) {
            deliveries.push(...(await this.webhooks.stage(tx, {
              id: randomUUID(), type: e.type, workspaceId: e.workspaceId, occurredAt: at, actor, data: e.data,
            })));
          }
          if (e.boardId) {
            messages.push({ type: e.type, boardId: e.boardId, actorId: actor?.id ?? null, originClientId: store?.clientId, data: e.data, at });
          }
        },
        afterCommit: (f) => after.push(f),
      }),
    );

    for (const m of messages) this.realtime.emitToBoard(m);
    if (deliveries.length) {
      // Nếu Redis tạm lỗi: delivery vẫn PENDING trong DB, bộ quét outbox sẽ đưa lại vào hàng đợi.
      this.webhooks.dispatch(deliveries).catch((e) => this.log.warn(`Không đưa được webhook vào hàng đợi: ${e.message}`));
    }
    for (const f of after) {
      try {
        await f();
      } catch (e) {
        this.log.warn(`afterCommit: ${(e as Error).message}`);
      }
    }
    return result;
  }
}
