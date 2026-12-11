import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import IORedis from 'ioredis';
import type { IncomingMessage } from 'http';
import type { Server, ServerOptions } from 'socket.io';
import { config } from '../common/config';

/** Socket.IO dùng Redis pub/sub → sự kiện phát ở instance này tới được client ở instance khác. */
export class RedisIoAdapter extends IoAdapter {
  private clients: IORedis[] = [];

  constructor(app: INestApplicationContext) {
    super(app);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server: Server = super.createIOServer(port, {
      ...options,
      // Trình duyệt luôn gửi Origin: chỉ chấp nhận origin của web app. Client không phải trình duyệt
      // (không có Origin) vẫn phải có access token hợp lệ.
      allowRequest: (req: IncomingMessage, cb: (err: string | null | undefined, ok: boolean) => void) => {
        const origin = req.headers.origin;
        cb(null, !origin || origin === config.webOrigin);
      },
      maxHttpBufferSize: 64 * 1024,
    });
    const pub = new IORedis(config.redisUrl, { lazyConnect: false });
    const sub = pub.duplicate();
    pub.on('error', () => undefined);
    sub.on('error', () => undefined);
    this.clients.push(pub, sub);
    server.adapter(createAdapter(pub, sub, { key: `${config.queuePrefix}:socket.io` }));
    return server;
  }

  async close(server: Server) {
    await super.close(server);
    await Promise.allSettled(this.clients.map((c) => c.quit()));
    this.clients = [];
  }
}
