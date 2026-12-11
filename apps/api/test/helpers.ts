import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';

export interface TestUser {
  id: string;
  email: string;
  token: string;
  cookie: string;
}

/** Mỗi lần chạy test dùng hậu tố email riêng → không lẫn thư cũ trong Mailpit. */
const RUN = Date.now().toString(36);

export class TestEnv {
  app: INestApplication;
  prisma: PrismaService;
  private n = 0;
  private sockets: Socket[] = [];

  async start() {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    this.app = setupApp(mod.createNestApplication());
    await this.app.listen(0, '127.0.0.1');
    this.prisma = this.app.get(PrismaService);
    return this;
  }

  async stop() {
    this.sockets.forEach((s) => s.disconnect());
    await this.app.close();
  }

  async reset() {
    this.sockets.forEach((s) => s.disconnect());
    this.sockets = [];
    await this.prisma.$executeRawUnsafe(
      'TRUNCATE "AuditLog","WebhookDelivery","Webhook","Attachment","ApiToken","EmailToken","Comment","Card","Column","Board","Invite","Membership","Workspace","Session","User" CASCADE',
    );
  }

  url() {
    const { port } = this.app.getHttpServer().address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  http() {
    return request(this.app.getHttpServer());
  }

  email(label: string) {
    return `${label}${++this.n}.${RUN}@test.dev`;
  }

  /** Đăng ký user mới (mặc định đánh dấu đã xác thực email) và trả về access token + cookie refresh. */
  async user(label = 'u', opts: { verified?: boolean } = {}): Promise<TestUser> {
    const email = this.email(label);
    const res = await this.http().post('/api/auth/register').send({ email, name: label, password: 'password123' }).expect(201);
    if (opts.verified !== false) {
      await this.prisma.user.update({ where: { id: res.body.user.id }, data: { emailVerifiedAt: new Date() } });
    }
    return { id: res.body.user.id, email, token: res.body.accessToken, cookie: refreshCookie(res) };
  }

  /** Gọi API bằng access token của user hoặc bằng một API token (`tfp_…`). */
  as(u: TestUser | string) {
    const h = this.http();
    const token = typeof u === 'string' ? u : u.token;
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return {
      get: (url: string) => auth(h.get(url)),
      post: (url: string) => auth(h.post(url)),
      patch: (url: string) => auth(h.patch(url)),
      delete: (url: string) => auth(h.delete(url)),
    };
  }

  /** Tạo workspace do `owner` sở hữu và thêm các user còn lại với vai trò tương ứng qua link mời. */
  async workspace(owner: TestUser, members: [TestUser, 'ADMIN' | 'MEMBER' | 'VIEWER'][] = []) {
    const ws = await this.as(owner).post('/api/workspaces').send({ name: 'WS' }).expect(201);
    for (const [u, role] of members) {
      const inv = await this.as(owner).post(`/api/workspaces/${ws.body.id}/invites`).send({ role }).expect(201);
      await this.as(u).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    }
    return ws.body.id as string;
  }

  async board(u: TestUser, wsId: string, body: Record<string, unknown> = {}) {
    const b = await this.as(u).post(`/api/workspaces/${wsId}/boards`).send({ name: 'Board', ...body }).expect(201);
    const full = await this.as(u).get(`/api/boards/${b.body.id}`).expect(200);
    return full.body as { id: string; columns: { id: string; name: string }[] };
  }

  async card(u: TestUser, columnId: string, title = 'Card') {
    const r = await this.as(u).post(`/api/columns/${columnId}/cards`).send({ title }).expect(201);
    return r.body as { id: string; version: number };
  }

  audit(where: { action?: string; workspaceId?: string } = {}) {
    return this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } });
  }

  /** Kết nối Socket.IO bằng access token. */
  async socket(u: TestUser | null, opts: { token?: string } = {}): Promise<Socket> {
    const s = io(this.url(), {
      path: '/api/socket.io', transports: ['websocket'], reconnection: false, forceNew: true,
      auth: { token: opts.token ?? u?.token ?? '' },
    });
    this.sockets.push(s);
    await new Promise<void>((resolve, reject) => {
      s.once('connect', () => resolve());
      s.once('connect_error', (e) => reject(e));
    });
    return s;
  }
}

export function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c = raw?.find((x) => x.startsWith('tf_rt='));
  return c ? c.split(';')[0] : '';
}

/** Chờ điều kiện đúng (polling). */
export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 8000, stepMs = 100): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor timeout${last ? `: ${(last as Error).message}` : ''}`);
}

/** Đợi một sự kiện socket thỏa điều kiện. */
export function nextEvent<T = any>(s: Socket, event: string, pred: (d: T) => boolean = () => true, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off(event, h); reject(new Error(`timeout waiting for ${event}`)); }, timeoutMs);
    const h = (d: T) => { if (pred(d)) { clearTimeout(t); s.off(event, h); resolve(d); } };
    s.on(event, h);
  });
}

export function emitAck<T = any>(s: Socket, event: string, data: unknown): Promise<T> {
  return new Promise((resolve) => s.emit(event, data, (r: T) => resolve(r)));
}

/** Đọc email mới nhất gửi tới `to` trong Mailpit (local SMTP giả). */
export async function latestMail(to: string, subjectIncludes?: string): Promise<{ subject: string; text: string }> {
  const api = process.env.MAILPIT_API!;
  return waitFor(async () => {
    const r = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await r.json()) as { messages: { ID: string; Subject: string }[] };
    const m = body.messages.find((x) => !subjectIncludes || x.Subject.includes(subjectIncludes));
    if (!m) return null;
    const full = (await (await fetch(`${api}/api/v1/message/${m.ID}`)).json()) as { Subject: string; Text: string };
    return { subject: full.Subject, text: full.Text };
  }, 10000, 200);
}

export const tokenFromMail = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
