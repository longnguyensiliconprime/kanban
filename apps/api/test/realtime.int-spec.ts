import { emitAck, nextEvent, TestEnv, TestUser } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());

let owner: TestUser, member: TestUser, member2: TestUser, viewer: TestUser, outsider: TestUser;
let ws: string;
let board: { id: string; columns: { id: string }[] };

beforeEach(async () => {
  await env.reset();
  [owner, member, member2, viewer, outsider] = await Promise.all(
    ['owner', 'member', 'member2', 'viewer', 'outsider'].map((l) => env.user(l)),
  );
  ws = await env.workspace(owner, [[member, 'MEMBER'], [member2, 'MEMBER'], [viewer, 'VIEWER']]);
  board = await env.board(owner, ws);
});

describe('Socket authentication', () => {
  it('rejects connections without a valid access token', async () => {
    await expect(env.socket(null, { token: '' })).rejects.toThrow('unauthorized');
    await expect(env.socket(null, { token: 'not-a-jwt' })).rejects.toThrow('unauthorized');
    const t = (await env.as(member).post('/api/tokens').send({ name: 'x', scope: 'READ', expiresInDays: 1 })).body.token;
    await expect(env.socket(null, { token: t })).rejects.toThrow('unauthorized'); // API token không dùng cho socket
  });

  it('negative: outsiders and non-viewers of a private board cannot join its room', async () => {
    const priv = await env.board(member, ws, { visibility: 'PRIVATE' });
    const so = await env.socket(outsider);
    expect(await emitAck(so, 'board:join', { boardId: board.id })).toEqual({ ok: false, error: 'not_found' });
    const s2 = await env.socket(member2);
    expect(await emitAck(s2, 'board:join', { boardId: priv.id })).toEqual({ ok: false, error: 'not_found' });
    const sv = await env.socket(viewer);
    expect((await emitAck(sv, 'board:join', { boardId: board.id })).ok).toBe(true);
    expect(await emitAck(sv, 'board:join', { boardId: '../../etc' })).toEqual({ ok: false, error: 'invalid' });
  });

  it('logout / session revocation disconnects the socket immediately', async () => {
    const s = await env.socket(member);
    const gone = new Promise((r) => s.once('disconnect', r));
    await env.as(member).post('/api/auth/logout').expect(204);
    await gone;
  });
});

describe('Live updates & presence', () => {
  it('others on the board receive card/comment/column events; outsiders do not', async () => {
    const sv = await env.socket(viewer);
    const so = await env.socket(outsider);
    await emitAck(sv, 'board:join', { boardId: board.id });
    let leaked = false;
    so.on('board:event', () => (leaked = true));

    const created = nextEvent(sv, 'board:event', (e) => e.type === 'card.created');
    const card = await env.card(member, board.columns[0].id, 'Live!');
    const ev = await created;
    expect(ev).toMatchObject({ boardId: board.id, actorId: member.id, data: { card: { id: card.id, title: 'Live!' } } });

    const commented = nextEvent(sv, 'board:event', (e) => e.type === 'comment.created');
    await env.as(member).post(`/api/cards/${card.id}/comments`).send({ body: 'hi' }).expect(201);
    await commented;

    const moved = nextEvent(sv, 'board:event', (e) => e.type === 'card.moved');
    await env.as(member).post(`/api/cards/${card.id}/move`).send({ columnId: board.columns[1].id, index: 0 }).expect(200);
    expect((await moved).data.to.columnId).toBe(board.columns[1].id);

    const col = nextEvent(sv, 'board:event', (e) => e.type === 'column.created');
    await env.as(member).post(`/api/boards/${board.id}/columns`).send({ name: 'New' }).expect(201);
    await col;
    expect(leaked).toBe(false);
  });

  it('passes the X-Client-Id of the originating tab so clients can ignore their own echo', async () => {
    const sv = await env.socket(viewer);
    await emitAck(sv, 'board:join', { boardId: board.id });
    const ev = nextEvent(sv, 'board:event', (e) => e.type === 'card.created');
    await env.as(member).post(`/api/columns/${board.columns[0].id}/cards`).set('X-Client-Id', 'tab-123').send({ title: 'x' }).expect(201);
    expect((await ev).originClientId).toBe('tab-123');
  });

  it('presence lists who is viewing and updates on leave/disconnect', async () => {
    const a = await env.socket(member);
    const b = await env.socket(viewer);
    const r1 = await emitAck(a, 'board:join', { boardId: board.id });
    expect(r1.presence.map((u: { id: string }) => u.id)).toEqual([member.id]);
    const seen = nextEvent(a, 'board:presence', (p) => p.users.length === 2);
    await emitAck(b, 'board:join', { boardId: board.id });
    expect((await seen).users.map((u: { id: string }) => u.id).sort()).toEqual([member.id, viewer.id].sort());
    const left = nextEvent(a, 'board:presence', (p) => p.users.length === 1);
    b.disconnect();
    expect((await left).users[0].id).toBe(member.id);
  });

  it('members who lose access are removed from the room (removed from WS, board made private)', async () => {
    const sv = await env.socket(viewer);
    await emitAck(sv, 'board:join', { boardId: board.id });
    const lost = nextEvent(sv, 'board:access_lost');
    await env.as(owner).patch(`/api/boards/${board.id}`).send({ visibility: 'PRIVATE' }).expect(200);
    expect((await lost).boardId).toBe(board.id);
    let leaked = false;
    sv.on('board:event', () => (leaked = true));
    await env.card(owner, board.columns[0].id);
    await new Promise((r) => setTimeout(r, 200));
    expect(leaked).toBe(false);

    await env.as(owner).patch(`/api/boards/${board.id}`).send({ visibility: 'WORKSPACE' }).expect(200);
    const sm = await env.socket(member2);
    await emitAck(sm, 'board:join', { boardId: board.id });
    const kicked = nextEvent(sm, 'board:access_lost');
    await env.as(owner).delete(`/api/workspaces/${ws}/members/${member2.id}`).expect(204);
    await kicked;
  });
});

describe('API token context does not leak into checks for other users', () => {
  it('an Admin acting through a WRITE token does not eject Viewers from board rooms', async () => {
    const admin = await env.user('admin');
    const inv = await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'ADMIN' }).expect(201);
    await env.as(admin).post(`/api/invites/${inv.body.token}/accept`).expect(201);
    const token = (await env.as(admin).post('/api/tokens').send({ name: 't', scope: 'WRITE', expiresInDays: 1 }).expect(201)).body.token;
    const sv = await env.socket(viewer);
    await emitAck(sv, 'board:join', { boardId: board.id });
    let lost = false;
    sv.on('board:access_lost', () => (lost = true));
    await env.as(token).patch(`/api/workspaces/${ws}/members/${member2.id}`).send({ role: 'VIEWER' }).expect(200);
    const ev = nextEvent(sv, 'board:event', (e) => e.type === 'card.created');
    await env.card(owner, board.columns[0].id);
    await ev;
    expect(lost).toBe(false);
  });
});

describe('Concurrent edits (last write wins + notification)', () => {
  it('the overwritten user is notified with their value; the overwriter is told too', async () => {
    const card = await env.card(owner, board.columns[0].id, 'Original');
    const base = card.version;
    const sa = await env.socket(member);
    // A (member) sửa tiêu đề trước.
    await env.as(member).patch(`/api/cards/${card.id}`).send({ title: 'A version', baseVersion: base }).expect(200);
    // B (member2) vẫn nhìn bản cũ (base) và sửa tiêu đề → ghi đè A.
    const notified = nextEvent(sa, 'card:overwritten');
    const r = await env.as(member2).patch(`/api/cards/${card.id}`).send({ title: 'B version', baseVersion: base }).expect(200);
    expect(r.body.title).toBe('B version');
    expect(r.body.overwrote).toEqual([{ field: 'title', user: { id: member.id, name: 'member' } }]);
    const n = await notified;
    expect(n).toMatchObject({ cardId: card.id, by: { id: member2.id }, fields: [{ field: 'title', yourValue: 'A version', newValue: 'B version' }] });
    const log = await env.audit({ action: 'card.updated' });
    expect(log[1].metadata).toMatchObject({ overwrote: [{ field: 'title', userId: member.id }] });
  });

  it('editing different fields or with an up-to-date version is not reported as a conflict', async () => {
    const card = await env.card(owner, board.columns[0].id);
    const a = await env.as(member).patch(`/api/cards/${card.id}`).send({ title: 'T', baseVersion: card.version }).expect(200);
    const b = await env.as(member2).patch(`/api/cards/${card.id}`).send({ priority: 'HIGH', baseVersion: card.version }).expect(200);
    expect(b.body.overwrote).toEqual([]);
    const c = await env.as(member2).patch(`/api/cards/${card.id}`).send({ title: 'T2', baseVersion: a.body.version }).expect(200);
    expect(c.body.overwrote).toEqual([]);
  });

  it('two concurrent drags of the same card end consistently and the earlier mover is notified', async () => {
    const card = await env.card(owner, board.columns[0].id);
    const sa = await env.socket(member);
    await env.as(member).post(`/api/cards/${card.id}/move`).send({ columnId: board.columns[1].id, index: 0, baseVersion: card.version }).expect(200);
    const notified = nextEvent(sa, 'card:overwritten');
    const r = await env.as(member2).post(`/api/cards/${card.id}/move`).send({ columnId: board.columns[2].id, index: 0, baseVersion: card.version }).expect(200);
    expect(r.body.overwrote[0]).toMatchObject({ field: 'position', user: { id: member.id } });
    expect((await notified).fields[0]).toMatchObject({ field: 'position', newValue: expect.any(String) });
    const full = await env.as(owner).get(`/api/boards/${board.id}`).expect(200);
    const where = full.body.columns.filter((c: { cards: { id: string }[] }) => c.cards.some((k) => k.id === card.id));
    expect(where).toHaveLength(1);
    expect(where[0].id).toBe(board.columns[2].id);

    // Kéo đồng thời thật sự: kết quả cuối vẫn nhất quán (thẻ chỉ ở đúng một cột, vị trí liên tục).
    await Promise.all([
      env.as(member).post(`/api/cards/${card.id}/move`).send({ columnId: board.columns[0].id, index: 0 }),
      env.as(member2).post(`/api/cards/${card.id}/move`).send({ columnId: board.columns[1].id, index: 0 }),
    ]);
    const after = await env.as(owner).get(`/api/boards/${board.id}`).expect(200);
    const all = after.body.columns.flatMap((c: { cards: { id: string; position: number }[] }) => c.cards);
    expect(all.filter((k: { id: string }) => k.id === card.id)).toHaveLength(1);
    for (const c of after.body.columns) {
      expect(c.cards.map((k: { position: number }) => k.position)).toEqual(c.cards.map((_: unknown, i: number) => i));
    }
  });
});
