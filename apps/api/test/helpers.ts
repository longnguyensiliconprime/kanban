import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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

export class TestEnv {
  app: INestApplication;
  prisma: PrismaService;
  private n = 0;

  async start() {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    this.app = setupApp(mod.createNestApplication());
    await this.app.init();
    this.prisma = this.app.get(PrismaService);
    return this;
  }

  async stop() {
    await this.app.close();
  }

  async reset() {
    await this.prisma.$executeRawUnsafe(
      'TRUNCATE "AuditLog","Comment","Card","Column","Board","Invite","Membership","Workspace","Session","User" CASCADE',
    );
  }

  http() {
    return request(this.app.getHttpServer());
  }

  /** Đăng ký user mới và trả về access token + cookie refresh. */
  async user(label = 'u'): Promise<TestUser> {
    const email = `${label}${++this.n}@test.dev`;
    const res = await this.http().post('/api/auth/register').send({ email, name: label, password: 'password123' }).expect(201);
    return { id: res.body.user.id, email, token: res.body.accessToken, cookie: refreshCookie(res) };
  }

  as(u: TestUser) {
    const h = this.http();
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${u.token}`);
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

  audit(where: { action?: string; workspaceId?: string } = {}) {
    return this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } });
  }
}

export function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c = raw?.find((x) => x.startsWith('tf_rt='));
  return c ? c.split(';')[0] : '';
}
