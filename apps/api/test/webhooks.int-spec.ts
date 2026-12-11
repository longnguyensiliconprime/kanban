import { createHmac } from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { TestEnv, TestUser, waitFor } from './helpers';

const env = new TestEnv();

/** Máy chủ nhận webhook giả: ghi lại request, trả về mã trạng thái theo kịch bản. */
interface Received { headers: http.IncomingHttpHeaders; body: string }
let received: Received[] = [];
let statuses: number[] = [];
let receiver: http.Server;
let hookUrl: string;

beforeAll(async () => {
  await env.start();
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = statuses.shift() ?? 200;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});
afterAll(async () => {
  await env.stop();
  await new Promise((r) => receiver.close(r));
});

let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser, outsider: TestUser;
let ws: string;

beforeEach(async () => {
  await env.reset();
  received = [];
  statuses = [];
  process.env.WEBHOOK_ALLOW_PRIVATE = 'true';
  [owner, admin, member, viewer, outsider] = await Promise.all(
    ['owner', 'admin', 'member', 'viewer', 'outsider'].map((l) => env.user(l)),
  );
  ws = await env.workspace(owner, [[admin, 'ADMIN'], [member, 'MEMBER'], [viewer, 'VIEWER']]);
});

const createHook = async (u: TestUser, events = ['card.created', 'card.moved', 'comment.created', 'member.role_changed']) =>
  (await env.as(u).post(`/api/workspaces/${ws}/webhooks`).send({ url: hookUrl, events }).expect(201)).body as {
    id: string; secret: string;
  };

const verify = (secret: string, r: Received) => {
  const sig = String(r.headers['x-taskflow-signature']);
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig) ?? [];
  const expected = createHmac('sha256', secret).update(`${t}.${r.body}`).digest('hex');
  return v1 === expected && Math.abs(Date.now() / 1000 - Number(t)) < 300;
};

describe('Webhook permissions', () => {
  it('only Owner/Admin manage webhooks (Member/Viewer 403, outsider 404)', async () => {
    const h = await createHook(admin);
    await env.as(member).get(`/api/workspaces/${ws}/webhooks`).expect(403);
    await env.as(viewer).post(`/api/workspaces/${ws}/webhooks`).send({ url: hookUrl, events: ['card.created'] }).expect(403);
    await env.as(outsider).get(`/api/workspaces/${ws}/webhooks`).expect(404);
    await env.as(member).patch(`/api/webhooks/${h.id}`).send({ active: false }).expect(403);
    await env.as(member).delete(`/api/webhooks/${h.id}`).expect(403);
    await env.as(member).get(`/api/webhooks/${h.id}/deliveries`).expect(403);
    await env.as(owner).get(`/api/webhooks/${h.id}`).expect(200);
  });

  it("negative: Admin of another workspace cannot touch this workspace's webhook or deliveries (404)", async () => {
    const h = await createHook(owner);
    await env.as(owner).post(`/api/webhooks/${h.id}/ping`).expect(202);
    const d = await waitFor(async () => (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items[0]);
    await env.workspace(outsider); // outsider là Owner của workspace riêng
    await env.as(outsider).get(`/api/webhooks/${h.id}`).expect(404);
    await env.as(outsider).patch(`/api/webhooks/${h.id}`).send({ url: 'https://example.com' }).expect(404);
    await env.as(outsider).post(`/api/webhooks/${h.id}/rotate-secret`).expect(404);
    await env.as(outsider).get(`/api/webhooks/${h.id}/deliveries`).expect(404);
    await env.as(outsider).post(`/api/webhook-deliveries/${d.id}/redeliver`).expect(404);
    await env.as(member).post(`/api/webhook-deliveries/${d.id}/redeliver`).expect(403);
  });

  it('validates events and secret is returned only on create/rotate', async () => {
    await env.as(owner).post(`/api/workspaces/${ws}/webhooks`).send({ url: hookUrl, events: ['card.exploded'] }).expect(400);
    await env.as(owner).post(`/api/workspaces/${ws}/webhooks`).send({ url: 'ftp://x.example.com', events: ['card.created'] }).expect(400);
    await env.as(owner).post(`/api/workspaces/${ws}/webhooks`).send({ url: 'https://u:p@example.com/h', events: ['card.created'] }).expect(400);
    const h = await createHook(owner);
    expect(h.secret).toMatch(/^whsec_/);
    const list = await env.as(owner).get(`/api/workspaces/${ws}/webhooks`).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(h.secret);
    const row = await env.prisma.webhook.findUniqueOrThrow({ where: { id: h.id } });
    expect(row.secretEncrypted).not.toContain(h.secret.slice(6));
    expect((await env.audit({ action: 'webhook.created' }))[0].category).toBe('SECURITY');
  });
});

describe('Webhook ownership', () => {
  it('webhooks created by an Admin are disabled when that Admin is demoted or removed; re-enabling transfers responsibility', async () => {
    const h = await createHook(admin, ['card.created']);
    await env.as(owner).patch(`/api/workspaces/${ws}/members/${admin.id}`).send({ role: 'MEMBER' }).expect(200);
    expect((await env.as(owner).get(`/api/webhooks/${h.id}`)).body.active).toBe(false);
    const b = await env.board(owner, ws);
    await env.card(owner, b.columns[0].id);
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(0);
    const log = (await env.audit({ action: 'webhook.updated' })).find((a) => a.entityId === h.id);
    expect(log?.metadata).toMatchObject({ reason: 'creator_demoted' });

    await env.as(owner).patch(`/api/webhooks/${h.id}`).send({ active: true }).expect(200);
    expect((await env.prisma.webhook.findUniqueOrThrow({ where: { id: h.id } })).createdById).toBe(owner.id);

    const h2 = await createHook(owner, ['card.created']);
    await env.as(owner).patch(`/api/workspaces/${ws}/members/${member.id}`).send({ role: 'ADMIN' }).expect(200);
    const h3 = await createHook(member, ['card.created']);
    await env.as(owner).delete(`/api/workspaces/${ws}/members/${member.id}`).expect(204);
    expect((await env.as(owner).get(`/api/webhooks/${h3.id}`)).body.active).toBe(false);
    expect((await env.as(owner).get(`/api/webhooks/${h2.id}`)).body.active).toBe(true);
  });
});

describe('SSRF protection', () => {
  it('blocks loopback, private, link-local/metadata and mapped addresses unless explicitly allowed', async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = 'false';
    for (const url of [
      'http://127.0.0.1/x', 'http://localhost:8080/x', 'http://10.1.2.3/x', 'http://192.168.1.10/x', 'http://172.20.0.1/x',
      'http://169.254.169.254/latest/meta-data', 'http://[::1]/x', 'http://[::ffff:127.0.0.1]/x', 'http://0.0.0.0/x',
      'http://100.64.0.1/x', 'http://[fd00::1]/x',
    ]) {
      const r = await env.as(owner).post(`/api/workspaces/${ws}/webhooks`).send({ url, events: ['card.created'] });
      expect([url, r.status]).toEqual([url, 400]);
    }
    // Hồi quy: địa chỉ công khai vẫn được chấp nhận khi đang chặn địa chỉ nội bộ.
    for (const url of ['http://93.184.216.34/hook', 'https://[2606:4700:4700::1111]/hook']) {
      const r = await env.as(owner).post(`/api/workspaces/${ws}/webhooks`).send({ url, events: ['card.created'], active: false });
      expect([url, r.status]).toEqual([url, 201]);
    }
  });

  it('re-checks at delivery time (URL saved while allowed is refused later)', async () => {
    const h = await createHook(owner);
    process.env.WEBHOOK_ALLOW_PRIVATE = 'false';
    await env.as(owner).post(`/api/webhooks/${h.id}/ping`).expect(202);
    const d = await waitFor(async () => {
      const items = (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items;
      return items[0]?.status === 'FAILED' ? items[0] : null;
    });
    expect(d.error).toMatch(/nội bộ/);
    expect(received).toHaveLength(0);
  });
});

describe('Delivery', () => {
  it('sends signed events for subscribed types only', async () => {
    const h = await createHook(owner, ['card.created']);
    const b = await env.board(member, ws);
    const card = await env.card(member, b.columns[0].id, 'Hello hook');
    await env.as(member).post(`/api/cards/${card.id}/comments`).send({ body: 'not subscribed' }).expect(201);
    await waitFor(async () => received.length >= 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(1);
    const r = received[0];
    expect(verify(h.secret, r)).toBe(true);
    expect(r.headers['x-taskflow-event']).toBe('card.created');
    const payload = JSON.parse(r.body);
    expect(payload).toMatchObject({ type: 'card.created', workspaceId: ws, actor: { id: member.id }, data: { card: { id: card.id, title: 'Hello hook' } } });
    const deliveries = (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items;
    expect(deliveries[0]).toMatchObject({ status: 'SUCCESS', attempts: 1, responseStatus: 200 });
  });

  it('retries failures with a limit, then marks FAILED; manual redeliver works', async () => {
    const h = await createHook(owner, ['member.role_changed']);
    statuses = [500, 502, 503]; // WEBHOOK_MAX_ATTEMPTS=3 trong test
    await env.as(owner).patch(`/api/workspaces/${ws}/members/${viewer.id}`).send({ role: 'MEMBER' }).expect(200);
    const failed = await waitFor(async () => {
      const d = (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items[0];
      return d?.status === 'FAILED' ? d : null;
    }, 15000);
    expect(failed).toMatchObject({ attempts: 3, responseStatus: 503 });
    expect(received).toHaveLength(3);
    // Cùng một sự kiện → cùng id trong payload (bên nhận khử trùng lặp được).
    expect(new Set(received.map((r) => JSON.parse(r.body).id)).size).toBe(1);

    await env.as(admin).post(`/api/webhook-deliveries/${failed.id}/redeliver`).expect(202);
    await waitFor(async () => received.length === 4);
    const items = (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items;
    await waitFor(async () => (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items[0].status === 'SUCCESS');
    expect(items[0].redeliveryOfId).toBe(failed.id);
    expect(await env.audit({ action: 'webhook.redelivered' })).toHaveLength(1);
  });

  it('a retry that succeeds marks SUCCESS', async () => {
    const h = await createHook(owner, ['member.role_changed']);
    statuses = [500];
    await env.as(owner).patch(`/api/workspaces/${ws}/members/${viewer.id}`).send({ role: 'MEMBER' }).expect(200);
    const d = await waitFor(async () => {
      const x = (await env.as(owner).get(`/api/webhooks/${h.id}/deliveries`)).body.items[0];
      return x?.status === 'SUCCESS' ? x : null;
    }, 10000);
    expect(d.attempts).toBe(2);
  });

  it('disabled webhooks receive nothing; rotated secret signs new deliveries; delete stops everything', async () => {
    const h = await createHook(owner, ['card.created']);
    await env.as(owner).patch(`/api/webhooks/${h.id}`).send({ active: false }).expect(200);
    const b = await env.board(member, ws);
    await env.card(member, b.columns[0].id);
    await new Promise((r) => setTimeout(r, 400));
    expect(received).toHaveLength(0);

    await env.as(owner).patch(`/api/webhooks/${h.id}`).send({ active: true }).expect(200);
    const { secret } = (await env.as(owner).post(`/api/webhooks/${h.id}/rotate-secret`).expect(200)).body;
    await env.card(member, b.columns[0].id);
    await waitFor(async () => received.length === 1);
    expect(verify(secret, received[0])).toBe(true);
    expect(verify(h.secret, received[0])).toBe(false);

    await env.as(owner).delete(`/api/webhooks/${h.id}`).expect(204);
    await env.card(member, b.columns[0].id);
    await new Promise((r) => setTimeout(r, 400));
    expect(received).toHaveLength(1);
    const actions = (await env.audit({ workspaceId: ws })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['webhook.updated', 'webhook.secret_rotated', 'webhook.deleted']));
  });

  it('a rolled-back change produces no delivery (outbox in the same transaction)', async () => {
    await createHook(owner, ['card.moved']);
    const b = await env.board(member, ws);
    const card = await env.card(member, b.columns[0].id);
    const other = await env.board(member, ws);
    await env.as(member).post(`/api/cards/${card.id}/move`).send({ columnId: other.columns[0].id, index: 0 }).expect(400);
    await new Promise((r) => setTimeout(r, 300));
    expect(await env.prisma.webhookDelivery.count()).toBe(0);
    expect(received).toHaveLength(0);
  });
});
