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

describe('Workspace access', () => {
  it('outsiders get 404 (no existence leak) on workspace, boards, cards', async () => {
    const b = await env.board(member, ws);
    await env.as(outsider).get(`/api/workspaces/${ws}`).expect(404);
    await env.as(outsider).get(`/api/workspaces/${ws}/members`).expect(404);
    await env.as(outsider).get(`/api/boards/${b.id}`).expect(404);
    await env.as(outsider).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'x' }).expect(404);
  });

  it('only Owner/Admin can read the audit log', async () => {
    await env.as(owner).get(`/api/workspaces/${ws}/audit-logs`).expect(200);
    await env.as(admin).get(`/api/workspaces/${ws}/audit-logs`).expect(200);
    await env.as(member).get(`/api/workspaces/${ws}/audit-logs`).expect(403);
    await env.as(viewer).get(`/api/workspaces/${ws}/audit-logs`).expect(403);
  });

  it('rename: Admin+ only; delete: Owner only with name confirmation', async () => {
    await env.as(member).patch(`/api/workspaces/${ws}`).send({ name: 'X' }).expect(403);
    await env.as(admin).patch(`/api/workspaces/${ws}`).send({ name: 'Renamed' }).expect(200);
    await env.as(admin).delete(`/api/workspaces/${ws}`).send({ confirmName: 'Renamed' }).expect(403);
    await env.as(owner).delete(`/api/workspaces/${ws}`).send({ confirmName: 'wrong' }).expect(400);
    await env.as(owner).delete(`/api/workspaces/${ws}`).send({ confirmName: 'Renamed' }).expect(204);
    await env.as(member).get(`/api/workspaces/${ws}`).expect(404);
  });
});

describe('Member management', () => {
  it('Admin manages Member/Viewer but not Admins or Owner, and cannot promote to Admin', async () => {
    await env.as(admin).patch(`/api/workspaces/${ws}/members/${viewer.id}`).send({ role: 'MEMBER' }).expect(200);
    await env.as(admin).patch(`/api/workspaces/${ws}/members/${member.id}`).send({ role: 'ADMIN' }).expect(403);
    await env.as(admin).patch(`/api/workspaces/${ws}/members/${owner.id}`).send({ role: 'VIEWER' }).expect(403);
    await env.as(admin).patch(`/api/workspaces/${ws}/members/${member.id}`).send({ role: 'OWNER' }).expect(400);
    await env.as(admin).delete(`/api/workspaces/${ws}/members/${owner.id}`).expect(403);
  });

  it('Member/Viewer cannot change roles or invite', async () => {
    await env.as(member).patch(`/api/workspaces/${ws}/members/${viewer.id}`).send({ role: 'MEMBER' }).expect(403);
    await env.as(member).post(`/api/workspaces/${ws}/invites`).send({ role: 'VIEWER' }).expect(403);
    await env.as(viewer).get(`/api/workspaces/${ws}/invites`).expect(403);
  });

  it('Owner cannot leave; others can; removed member loses access and is unassigned', async () => {
    const b = await env.board(owner, ws);
    const card = await env.as(owner).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 't', assigneeId: member.id }).expect(201);
    expect(card.body.assignee.id).toBe(member.id);
    await env.as(owner).post(`/api/workspaces/${ws}/leave`).expect(400);
    await env.as(viewer).post(`/api/workspaces/${ws}/leave`).expect(204);
    await env.as(admin).delete(`/api/workspaces/${ws}/members/${member.id}`).expect(204);
    await env.as(member).get(`/api/boards/${b.id}`).expect(404);
    const c = await env.as(owner).get(`/api/cards/${card.body.id}`).expect(200);
    expect(c.body.assignee).toBeNull();
  });

  it('ownership transfer keeps exactly one Owner; old Owner becomes Admin', async () => {
    await env.as(admin).post(`/api/workspaces/${ws}/transfer-ownership`).send({ userId: member.id }).expect(403);
    await env.as(owner).post(`/api/workspaces/${ws}/transfer-ownership`).send({ userId: member.id }).expect(204);
    const owners = await env.prisma.membership.findMany({ where: { workspaceId: ws, role: 'OWNER' } });
    expect(owners.map((o) => o.userId)).toEqual([member.id]);
    const old = await env.prisma.membership.findFirstOrThrow({ where: { workspaceId: ws, userId: owner.id } });
    expect(old.role).toBe('ADMIN');
    const [log] = await env.audit({ action: 'workspace.ownership_transferred' });
    expect(log).toMatchObject({ category: 'SECURITY', actorId: owner.id });
  });

  it('database rejects a second OWNER even if application logic is bypassed', async () => {
    await expect(
      env.prisma.membership.update({
        where: { workspaceId_userId: { workspaceId: ws, userId: admin.id } },
        data: { role: 'OWNER' },
      }),
    ).rejects.toThrow();
  });
});

describe('Invites', () => {
  it('Admin cannot create Admin invites; Owner can', async () => {
    await env.as(admin).post(`/api/workspaces/${ws}/invites`).send({ role: 'ADMIN' }).expect(403);
    await env.as(admin).post(`/api/workspaces/${ws}/invites`).send({ role: 'OWNER' }).expect(400);
    await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'ADMIN' }).expect(201);
  });

  it('token is stored hashed, honors maxUses, revocation and expiry', async () => {
    const inv = await env.as(admin).post(`/api/workspaces/${ws}/invites`).send({ role: 'VIEWER', maxUses: 1 }).expect(201);
    const stored = await env.prisma.invite.findUniqueOrThrow({ where: { id: inv.body.id } });
    expect(stored.tokenHash).not.toContain(inv.body.token);
    const preview = await env.http().get(`/api/invites/${inv.body.token}`).expect(200);
    expect(preview.body).toMatchObject({ role: 'VIEWER', valid: true, workspace: { id: ws } });

    const x = await env.user('x');
    const y = await env.user('y');
    const ok = await env.as(x).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    expect(ok.body).toMatchObject({ workspaceId: ws, role: 'VIEWER' });
    await env.as(y).post(`/api/invites/${inv.body.token}/accept`).expect(410);

    const inv2 = await env.as(admin).post(`/api/workspaces/${ws}/invites`).send({ role: 'MEMBER' }).expect(201);
    await env.as(admin).delete(`/api/workspaces/${ws}/invites/${inv2.body.id}`).expect(204);
    await env.as(y).post(`/api/invites/${inv2.body.token}/accept`).expect(410);

    const inv3 = await env.as(admin).post(`/api/workspaces/${ws}/invites`).send({ role: 'MEMBER' }).expect(201);
    await env.prisma.invite.update({ where: { id: inv3.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await env.as(y).post(`/api/invites/${inv3.body.token}/accept`).expect(410);
    await env.as(y).post(`/api/invites/not-a-real-token/accept`).expect(404);
  });

  it('accepting while already a member does not change role', async () => {
    const inv = await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'ADMIN' }).expect(201);
    const r = await env.as(viewer).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    expect(r.body).toMatchObject({ alreadyMember: true, role: 'VIEWER' });
  });
});

describe('Boards & cards', () => {
  it('Viewer: can view and comment, cannot create boards/columns/cards or move', async () => {
    const b = await env.board(member, ws);
    const card = await env.as(member).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 't' }).expect(201);
    await env.as(viewer).post(`/api/workspaces/${ws}/boards`).send({ name: 'x' }).expect(403);
    const view = await env.as(viewer).get(`/api/boards/${b.id}`).expect(200);
    expect(view.body.permissions).toMatchObject({ role: 'VIEWER', canEdit: false, canManage: false, canComment: true });
    await env.as(viewer).post(`/api/boards/${b.id}/columns`).send({ name: 'x' }).expect(403);
    await env.as(viewer).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 'x' }).expect(403);
    await env.as(viewer).patch(`/api/cards/${card.body.id}`).send({ title: 'hacked' }).expect(403);
    await env.as(viewer).post(`/api/cards/${card.body.id}/move`).send({ columnId: b.columns[1].id, index: 0 }).expect(403);
    await env.as(viewer).post(`/api/cards/${card.body.id}/archive`).expect(403);
    await env.as(viewer).post(`/api/cards/${card.body.id}/comments`).send({ body: 'looks good' }).expect(201);
  });

  it('private board: hidden from other Members/Viewers, visible to creator and Admin+', async () => {
    const b = await env.board(member, ws, { visibility: 'PRIVATE' });
    await env.as(viewer).get(`/api/boards/${b.id}`).expect(404);
    await env.as(admin).get(`/api/boards/${b.id}`).expect(200);
    await env.as(owner).get(`/api/boards/${b.id}`).expect(200);
    const other = await env.user('m2');
    const inv = await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'MEMBER' }).expect(201);
    await env.as(other).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    await env.as(other).get(`/api/boards/${b.id}`).expect(404);
    const list = await env.as(other).get(`/api/workspaces/${ws}/boards`).expect(200);
    expect(list.body.find((x: { id: string }) => x.id === b.id)).toBeUndefined();
    // Không thể phân công cho người không thấy board.
    await env.as(member).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 't', assigneeId: other.id }).expect(400);
  });

  it('board settings: creator or Admin+; other Members cannot', async () => {
    const b = await env.board(member, ws);
    const m2 = await env.user('m2');
    const inv = await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'MEMBER' }).expect(201);
    await env.as(m2).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    await env.as(m2).patch(`/api/boards/${b.id}`).send({ name: 'x' }).expect(403);
    await env.as(m2).delete(`/api/boards/${b.id}`).expect(403);
    await env.as(member).patch(`/api/boards/${b.id}`).send({ name: 'mine' }).expect(200);
    await env.as(admin).post(`/api/boards/${b.id}/archive`).expect(201);
    // Board đã lưu trữ: chỉ đọc.
    await env.as(member).post(`/api/boards/${b.id}/columns`).send({ name: 'x' }).expect(403);
  });

  it('permanent card delete: creator or Admin+, other Members can only archive', async () => {
    const b = await env.board(owner, ws);
    const card = await env.as(admin).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 't' }).expect(201);
    await env.as(member).delete(`/api/cards/${card.body.id}`).expect(403);
    await env.as(member).post(`/api/cards/${card.body.id}/archive`).expect(200);
    await env.as(admin).delete(`/api/cards/${card.body.id}`).expect(204);
  });

  it('comments: only author edits; author or Admin+ deletes', async () => {
    const b = await env.board(owner, ws);
    const card = await env.as(owner).post(`/api/columns/${b.columns[0].id}/cards`).send({ title: 't' }).expect(201);
    const c = await env.as(viewer).post(`/api/cards/${card.body.id}/comments`).send({ body: 'hi' }).expect(201);
    await env.as(member).patch(`/api/comments/${c.body.id}`).send({ body: 'x' }).expect(403);
    await env.as(admin).patch(`/api/comments/${c.body.id}`).send({ body: 'x' }).expect(403);
    await env.as(viewer).patch(`/api/comments/${c.body.id}`).send({ body: 'edited' }).expect(200);
    await env.as(member).delete(`/api/comments/${c.body.id}`).expect(403);
    await env.as(admin).delete(`/api/comments/${c.body.id}`).expect(204);
  });

  it('moves cards across columns keeping dense positions', async () => {
    const b = await env.board(member, ws);
    const [c0, c1] = b.columns;
    const ids: string[] = [];
    for (const t of ['a', 'b', 'c']) {
      ids.push((await env.as(member).post(`/api/columns/${c0.id}/cards`).send({ title: t }).expect(201)).body.id);
    }
    await env.as(member).post(`/api/cards/${ids[0]}/move`).send({ columnId: c1.id, index: 0 }).expect(200);
    await env.as(member).post(`/api/cards/${ids[2]}/move`).send({ columnId: c0.id, index: 0 }).expect(200);
    const full = await env.as(member).get(`/api/boards/${b.id}`).expect(200);
    const cols = full.body.columns as { id: string; cards: { title: string; position: number }[] }[];
    expect(cols[0].cards.map((c) => [c.title, c.position])).toEqual([['c', 0], ['b', 1]]);
    expect(cols[1].cards.map((c) => [c.title, c.position])).toEqual([['a', 0]]);
    // Không cho chuyển sang cột của board khác.
    const other = await env.board(member, ws);
    await env.as(member).post(`/api/cards/${ids[1]}/move`).send({ columnId: other.columns[0].id, index: 0 }).expect(400);
  });

  it('reorders columns only with the exact current set', async () => {
    const b = await env.board(member, ws);
    const ids = b.columns.map((c) => c.id);
    await env.as(member).post(`/api/boards/${b.id}/columns/reorder`).send({ columnIds: [ids[2], ids[0]] }).expect(409);
    await env.as(member).post(`/api/boards/${b.id}/columns/reorder`).send({ columnIds: [ids[2], ids[0], ids[1]] }).expect(204);
    const full = await env.as(member).get(`/api/boards/${b.id}`).expect(200);
    expect(full.body.columns.map((c: { id: string }) => c.id)).toEqual([ids[2], ids[0], ids[1]]);
  });
});
