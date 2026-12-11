import { Global, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import { Job, JobsOptions, Processor, Queue, Worker } from 'bullmq';
import IORedis, { Redis } from 'ioredis';
import { config } from '../common/config';

export type QueueName = 'email' | 'webhook';

/**
 * Hàng đợi BullMQ trên Redis. Worker chạy cùng tiến trình API (MVP) khi WORKERS_ENABLED=true;
 * có thể tách ra tiến trình riêng mà không đổi code gọi.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly log = new Logger('Queue');
  private readonly connection: Redis;
  private readonly queues = new Map<QueueName, Queue>();
  private readonly workers: Worker[] = [];
  private readonly extraConnections: Redis[] = [];

  constructor() {
    // maxRetriesPerRequest=null là yêu cầu của BullMQ cho kết nối dùng bởi Worker.
    this.connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
    this.connection.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
  }

  /** Kết nối Redis dùng chung (Socket.IO adapter tạo bản sao riêng). */
  redis() {
    return this.connection;
  }

  queue(name: QueueName) {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.connection, prefix: config.queuePrefix });
      this.queues.set(name, q);
    }
    return q;
  }

  add<T>(name: QueueName, jobName: string, data: T, opts?: JobsOptions) {
    return this.queue(name).add(jobName, data, {
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
      ...opts,
    });
  }

  process<T>(name: QueueName, processor: Processor<T>, opts: { concurrency?: number; onFailed?: (job: Job<T> | undefined, err: Error) => void } = {}) {
    if (!config.workersEnabled) return;
    const conn = this.connection.duplicate({ maxRetriesPerRequest: null });
    conn.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
    this.extraConnections.push(conn);
    const w = new Worker<T>(name, processor, {
      connection: conn,
      prefix: config.queuePrefix,
      concurrency: opts.concurrency ?? 5,
    });
    w.on('failed', (job, err) => {
      this.log.warn(`${name} job ${job?.id} failed (attempt ${job?.attemptsMade}): ${err.message}`);
      opts.onFailed?.(job, err);
    });
    w.on('error', (e) => this.log.warn(`${name} worker: ${e.message}`));
    this.workers.push(w);
  }

  async onModuleDestroy() {
    await Promise.allSettled(this.workers.map((w) => w.close()));
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    await Promise.allSettled([this.connection, ...this.extraConnections].map((c) => c.quit()));
  }
}

@Global()
@Module({ providers: [QueueService], exports: [QueueService] })
export class QueueModule {}
