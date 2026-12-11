import { TestEnv, TestUser } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());

let owner: TestUser, member: TestUser;
let ws: string;

beforeEach(async () => {
  await env.reset();
  owner = await env.user('owner');
  member = await env.user('member');
  ws = await env.workspace(owner, [[member, 'MEMBER']]);
});

describe('Audit log', () => {
  it('records actor, ip, user agent and category for each change', async () => {
    const b = await env.board(member, ws);
    const logs = await env.audit({ workspaceId: ws });
    expect(logs.map((l) => l.action)).toEqual(['workspace.created', 'invite.created', 'member.joined', 'board.created']);
    const boardLog = logs[3];
    expect(boardLog).toMatchObject({
      actorId: member.id, actorLabel: member.email, category: 'DATA', entityType: 'board', entityId: b.id,
    });
    expect(boardLog.ip).toBeTruthy();
    expect(logs.find((l) => l.action === 'member.joined')!.category).toBe('SECURITY');
  });

  it('card.updated stores a field diff but never the description text', async () => {
    const b = await env.board(member, ws);
    const card = await env.as(member).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'Old' }).expect(201);
    await env.as(member).patch(`/api/cards/${card.body.id}`)
      .send({ title: 'New', priority: 'HIGH', description: 'SECRET-TEXT', assigneeId: owner.id }).expect(200);
    const [log] = await env.audit({ action: 'card.updated' });
    expect(log.metadata).toMatchObject({
      changes: {
        title: { from: 'Old', to: 'New' },
        priority: { from: 'MEDIUM', to: 'HIGH' },
        assigneeId: { from: null, to: owner.id },
        description: { changed: true },
      },
    });
    expect(JSON.stringify(log.metadata)).not.toContain('SECRET-TEXT');
    // PATCH không đổi gì → không ghi log.
    await env.as(member).patch(`/api/cards/${card.body.id}`).send({ title: 'New' }).expect(200);
    expect(await env.audit({ action: 'card.updated' })).toHaveLength(1);
  });

  it('failed (rolled back) operations leave no audit entry', async () => {
    const before = (await env.audit({ workspaceId: ws })).length;
    await env.as(owner).delete(`/api/workspaces/${ws}`).send({ confirmName: 'wrong' }).expect(400);
    await env.as(member).post(`/api/workspaces/${ws}/invites`).send({ role: 'VIEWER' }).expect(403);
    expect(await env.audit({ workspaceId: ws })).toHaveLength(before);
  });

  it('filters by action prefix, category, actor and supports cursor pagination', async () => {
    const b = await env.board(member, ws);
    for (let i = 0; i < 5; i++) {
      await env.as(member).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: `c${i}` }).expect(201);
    }
    const q = (s: string) => env.as(owner).get(`/api/workspaces/${ws}/audit-logs?${s}`).expect(200).then((r) => r.body);
    expect((await q('action=card.')).items).toHaveLength(5);
    expect((await q(`actorId=${owner.id}`)).items.every((l: { actorId: string }) => l.actorId === owner.id)).toBe(true);
    expect((await q('category=SECURITY')).items.map((l: { action: string }) => l.action).sort())
      .toEqual(['invite.created', 'member.joined']);
    const p1 = await q('limit=3');
    expect(p1.items).toHaveLength(3);
    const p2 = await q(`limit=3&cursor=${p1.nextCursor}`);
    expect(p2.items[0].id).not.toBe(p1.items[2].id);
    const all = [...p1.items, ...p2.items].map((l: { id: string }) => l.id);
    expect(new Set(all).size).toBe(all.length);
    await env.as(owner).get(`/api/workspaces/${ws}/audit-logs?category=NOPE`).expect(400);
  });

  it('audit entries survive deletion of the workspace', async () => {
    await env.board(member, ws);
    await env.as(owner).delete(`/api/workspaces/${ws}`).send({ confirmName: 'WS' }).expect(204);
    const logs = await env.audit({ workspaceId: ws });
    expect(logs.map((l) => l.action)).toContain('board.created');
    expect(logs[logs.length - 1].action).toBe('workspace.deleted');
  });
});
