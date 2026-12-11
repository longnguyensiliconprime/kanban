import { TestEnv, TestUser } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());

let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser, outsider: TestUser;
let ws: string;

beforeEach(async () => {
  await env.reset();
  [owner, admin, member, viewer, outsider] = await Promise.all(
    ['owner', 'admin', 'member', 'viewer', 'outsider'].map((l) => env.user(l)),
  );
  ws = await env.workspace(owner, [[admin, 'ADMIN'], [member, 'MEMBER'], [viewer, 'VIEWER']]);
});

const create = async (u: TestUser, scope: 'READ' | 'WRITE', expiresInDays = 30) =>
  (await env.as(u).post('/api/tokens').send({ name: `${scope} token`, scope, expiresInDays }).expect(201)).body as {
    id: string; token: string;
  };

describe('API token lifecycle', () => {
  it('token is shown once, stored hashed, listed without the secret; revoke takes effect immediately', async () => {
    const t = await create(member, 'WRITE');
    expect(t.token).toMatch(/^tfp_[A-Za-z0-9_-]{43}$/);
    const row = await env.prisma.apiToken.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.tokenHash).not.toContain(t.token.slice(4));
    const list = await env.as(member).get('/api/tokens').expect(200);
    expect(JSON.stringify(list.body)).not.toContain(t.token);
    expect(list.body[0].prefix).toBe(`${t.token.slice(0, 12)}…`);

    await env.as(t.token).get(`/api/workspaces/${ws}`).expect(200);
    await env.as(member).delete(`/api/tokens/${t.id}`).expect(204);
    await env.as(t.token).get(`/api/workspaces/${ws}`).expect(401);
    expect((await env.audit({ action: 'token.created' }))[0].actorId).toBe(member.id);
    expect(await env.audit({ action: 'token.revoked' })).toHaveLength(1);
  });

  it('expired tokens are rejected; expiry must be 1–365 days', async () => {
    const t = await create(member, 'READ');
    await env.prisma.apiToken.update({ where: { id: t.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await env.as(t.token).get(`/api/workspaces/${ws}`).expect(401);
    await env.as(member).post('/api/tokens').send({ name: 'x', scope: 'READ', expiresInDays: 0 }).expect(400);
    await env.as(member).post('/api/tokens').send({ name: 'x', scope: 'READ', expiresInDays: 366 }).expect(400);
  });

  it("negative: cannot list/revoke someone else's token (404), forged tokens are 401", async () => {
    const t = await create(member, 'READ');
    await env.as(outsider).delete(`/api/tokens/${t.id}`).expect(404);
    await env.as(admin).delete(`/api/tokens/${t.id}`).expect(404);
    expect((await env.as(outsider).get('/api/tokens')).body).toEqual([]);
    await env.as(`${t.token.slice(0, -2)}xx`).get(`/api/workspaces/${ws}`).expect(401);
  });
});

describe('API token permissions never exceed the owner', () => {
  it('READ scope: GET only', async () => {
    const t = await create(member, 'READ');
    const b = await env.board(member, ws);
    await env.as(t.token).get(`/api/boards/${b.id}`).expect(200);
    await env.as(t.token).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'x' }).expect(403);
  });

  it('WRITE scope is bounded by the current role (Member cannot do Admin things)', async () => {
    const t = await create(member, 'WRITE');
    const b = await env.board(owner, ws);
    await env.as(t.token).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'via token' }).expect(201);
    await env.as(t.token).get(`/api/workspaces/${ws}/audit-logs`).expect(403);
    await env.as(t.token).patch(`/api/workspaces/${ws}/members/${viewer.id}`).send({ role: 'MEMBER' }).expect(403);
    const log = await env.audit({ action: 'card.created' });
    expect(log[0].apiTokenId).toBe(t.id);
  });

  it('demotion/removal applies to tokens immediately', async () => {
    const t = await create(member, 'WRITE');
    const b = await env.board(owner, ws);
    await env.as(owner).patch(`/api/workspaces/${ws}/members/${member.id}`).send({ role: 'VIEWER' }).expect(200);
    await env.as(t.token).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'x' }).expect(403);
    await env.as(owner).delete(`/api/workspaces/${ws}/members/${member.id}`).expect(204);
    await env.as(t.token).get(`/api/boards/${b.id}`).expect(404);
  });

  it('Viewer-only users can only create READ tokens; a WRITE token acts read-only where its owner is Viewer', async () => {
    await env.as(viewer).post('/api/tokens').send({ name: 'w', scope: 'WRITE', expiresInDays: 7 }).expect(400);
    await create(viewer, 'READ');

    // Member ở workspace khác nhưng Viewer ở `ws`: token WRITE vẫn không ghi được (kể cả bình luận) trong `ws`.
    const ws2 = await env.workspace(outsider, [[viewer, 'MEMBER']]);
    const t = await create(viewer, 'WRITE');
    const b = await env.board(owner, ws);
    const card = await env.card(owner, b.columns[0].id);
    await env.as(viewer).post(`/api/cards/${card.id}/comments`).send({ body: 'ok via session' }).expect(201);
    await env.as(t.token).post(`/api/cards/${card.id}/comments`).send({ body: 'via token' }).expect(403);
    await env.as(t.token).post(`/api/workspaces/${ws}/leave`).expect(403);
    const b2 = await env.board(outsider, ws2);
    await env.as(t.token).post(`/api/columns/${b2.columns[0].id}/cards`).send({ title: 'ok' }).expect(201);
  });

  it('tokens cannot manage accounts, sessions, tokens, webhooks, delete workspaces or transfer ownership', async () => {
    const t = await create(owner, 'WRITE');
    await env.as(t.token).get('/api/auth/me').expect(200);
    await env.as(t.token).get('/api/auth/sessions').expect(403);
    await env.as(t.token).post('/api/auth/change-password').send({ currentPassword: 'password123', newPassword: 'x'.repeat(10) }).expect(403);
    await env.as(t.token).post('/api/auth/logout').expect(403);
    await env.as(t.token).get('/api/tokens').expect(403);
    await env.as(t.token).post('/api/tokens').send({ name: 'x', scope: 'WRITE', expiresInDays: 1 }).expect(403);
    await env.as(t.token).get(`/api/workspaces/${ws}/webhooks`).expect(403);
    await env.as(t.token).delete(`/api/workspaces/${ws}`).send({ confirmName: 'WS' }).expect(403);
    await env.as(t.token).post(`/api/workspaces/${ws}/transfer-ownership`).send({ userId: admin.id }).expect(403);
    await env.as(owner).get(`/api/workspaces/${ws}`).expect(200);
  });

  it('outsider token sees nothing (404)', async () => {
    const t = await create(outsider, 'READ');
    const b = await env.board(owner, ws);
    await env.as(t.token).get(`/api/workspaces/${ws}`).expect(404);
    await env.as(t.token).get(`/api/boards/${b.id}`).expect(404);
  });
});
