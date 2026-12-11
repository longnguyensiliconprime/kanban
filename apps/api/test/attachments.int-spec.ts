import { existsSync } from 'fs';
import { join } from 'path';
import { TestEnv, TestUser, waitFor } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());

let owner: TestUser, admin: TestUser, member: TestUser, member2: TestUser, viewer: TestUser, outsider: TestUser;
let ws: string;
let board: { id: string; columns: { id: string }[] };
let cardId: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const stored = (key: string) => join(process.env.UPLOAD_DIR!, key);

beforeEach(async () => {
  await env.reset();
  delete process.env.ATTACHMENT_WORKSPACE_QUOTA_BYTES;
  delete process.env.ATTACHMENT_MAX_FILE_BYTES;
  [owner, admin, member, member2, viewer, outsider] = await Promise.all(
    ['owner', 'admin', 'member', 'member2', 'viewer', 'outsider'].map((l) => env.user(l)),
  );
  ws = await env.workspace(owner, [[admin, 'ADMIN'], [member, 'MEMBER'], [member2, 'MEMBER'], [viewer, 'VIEWER']]);
  board = await env.board(member, ws);
  cardId = (await env.card(member, board.columns[0].id)).id;
});

const upload = (u: TestUser, card: string, files: [Buffer, string][]) => {
  const r = env.as(u).post(`/api/cards/${card}/attachments`);
  for (const [buf, name] of files) r.attach('files', buf, name);
  return r;
};

describe('Upload', () => {
  it('Member uploads several files; type is detected server-side; audit + listing', async () => {
    const r = await upload(member, cardId, [[PNG, 'ảnh chụp.png'], [PDF, 'spec.pdf'], [Buffer.from('a,b\n1,2\n'), 'data.csv']]).expect(201);
    expect(r.body.map((a: { mimeType: string }) => a.mimeType)).toEqual(['image/png', 'application/pdf', 'text/csv; charset=utf-8']);
    expect(r.body[0].filename).toBe('ảnh chụp.png');
    expect(r.body[0].previewable).toBe(true);
    const card = await env.as(viewer).get(`/api/cards/${cardId}`).expect(200);
    expect(card.body.attachments).toHaveLength(3);
    expect(card.body.permissions.canUpload).toBe(false);
    const log = await env.audit({ action: 'attachment.uploaded' });
    expect(log).toHaveLength(3);
    expect(log[0].metadata).toMatchObject({ filename: 'ảnh chụp.png', cardId });
  });

  it('rejects disallowed types and spoofed content (html renamed to .png, svg, exe)', async () => {
    await upload(member, cardId, [[Buffer.from('<html><script>alert(1)</script></html>'), 'evil.png']]).expect(415);
    await upload(member, cardId, [[Buffer.from('<svg onload="alert(1)"/>'), 'x.svg']]).expect(415);
    await upload(member, cardId, [[Buffer.from('MZ\x90\x00'), 'setup.exe']]).expect(415);
    await upload(member, cardId, [[Buffer.from([0x00, 0x01, 0x02]), 'binary.txt']]).expect(415);
    // Một tệp xấu → cả lô bị từ chối, không có gì được lưu.
    await upload(member, cardId, [[PNG, 'ok.png'], [Buffer.from('x'), 'bad.svg']]).expect(415);
    expect(await env.prisma.attachment.count()).toBe(0);
  });

  it('path traversal in the filename is neutralised (stored under a server key)', async () => {
    const r = await upload(member, cardId, [[PNG, '../../../etc/passwd.png']]).expect(201);
    expect(r.body[0].filename).toBe('passwd.png');
    const row = await env.prisma.attachment.findUniqueOrThrow({ where: { id: r.body[0].id } });
    expect(row.storageKey).toMatch(new RegExp(`^${ws}/[0-9a-f-]{36}$`));
  });

  it('enforces the per-file size limit (413) and the workspace quota (413)', async () => {
    process.env.ATTACHMENT_MAX_FILE_BYTES = '1000';
    await upload(member, cardId, [[Buffer.concat([PNG, Buffer.alloc(2000)]), 'big.png']]).expect(413);
    delete process.env.ATTACHMENT_MAX_FILE_BYTES;

    process.env.ATTACHMENT_WORKSPACE_QUOTA_BYTES = String(PNG.length * 2);
    await upload(member, cardId, [[PNG, 'a.png'], [PNG, 'b.png']]).expect(201);
    const r = await upload(member, cardId, [[PNG, 'c.png']]).expect(413);
    expect(r.body.message).toMatch(/dung lượng/);
    const usage = await env.as(viewer).get(`/api/workspaces/${ws}/storage`).expect(200);
    expect(usage.body).toMatchObject({ usedBytes: PNG.length * 2, quotaBytes: PNG.length * 2 });
  });

  it('negative: Viewer 403, outsider 404, archived card 403, other workspace card id 404', async () => {
    await upload(viewer, cardId, [[PNG, 'a.png']]).expect(403);
    await upload(outsider, cardId, [[PNG, 'a.png']]).expect(404);
    await env.as(outsider).get(`/api/cards/${cardId}/attachments`).expect(404);
    await env.as(outsider).get(`/api/workspaces/${ws}/storage`).expect(404);
    await env.as(member).post(`/api/cards/${cardId}/archive`).expect(200);
    await upload(member, cardId, [[PNG, 'a.png']]).expect(403);
  });
});

describe('Download & privacy', () => {
  it('download sets safe headers; inline only for images/PDF', async () => {
    const [png, txt] = (await upload(member, cardId, [[PNG, 'p.png'], [Buffer.from('<b>hi</b>'), 'note.txt']]).expect(201)).body;
    const d = await env.as(viewer).get(`/api/attachments/${png.id}/download?inline=1`).buffer(true).expect(200);
    expect(d.headers['content-type']).toBe('image/png');
    expect(d.headers['content-disposition']).toMatch(/^inline;/);
    expect(d.headers['x-content-type-options']).toBe('nosniff');
    expect(d.headers['content-security-policy']).toMatch(/sandbox/);
    expect(Buffer.compare(d.body as Buffer, PNG)).toBe(0);
    const t = await env.as(viewer).get(`/api/attachments/${txt.id}/download?inline=1`).expect(200);
    expect(t.headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('files on a private board are only downloadable by those who can see the board', async () => {
    const priv = await env.board(member, ws, { visibility: 'PRIVATE' });
    const c = await env.card(member, priv.columns[0].id);
    const [a] = (await upload(member, c.id, [[PNG, 'secret.png']]).expect(201)).body;
    await env.as(member).get(`/api/attachments/${a.id}/download`).expect(200);
    await env.as(admin).get(`/api/attachments/${a.id}/download`).expect(200);
    await env.as(member2).get(`/api/attachments/${a.id}/download`).expect(404);
    await env.as(viewer).get(`/api/attachments/${a.id}/download`).expect(404);
    await env.as(outsider).get(`/api/attachments/${a.id}/download`).expect(404);
    await env.as(member2).delete(`/api/attachments/${a.id}`).expect(404);
  });
});

describe('Delete & cleanup', () => {
  it('Member deletes own file only; Admin/Owner delete any; Viewer cannot', async () => {
    const [mine] = (await upload(member, cardId, [[PNG, 'm.png']]).expect(201)).body;
    const [theirs] = (await upload(member2, cardId, [[PNG, 't.png']]).expect(201)).body;
    await env.as(member).delete(`/api/attachments/${theirs.id}`).expect(403);
    await env.as(viewer).delete(`/api/attachments/${mine.id}`).expect(403);
    await env.as(member).delete(`/api/attachments/${mine.id}`).expect(204);
    await env.as(admin).delete(`/api/attachments/${theirs.id}`).expect(204);
    expect(await env.audit({ action: 'attachment.deleted' })).toHaveLength(2);
  });

  it('deleting the card, the board or the workspace removes the files from disk', async () => {
    const [a] = (await upload(member, cardId, [[PNG, 'a.png']]).expect(201)).body;
    const c2 = await env.card(member, board.columns[0].id, 'second');
    const [b] = (await upload(member, c2.id, [[PNG, 'b.png']]).expect(201)).body;
    const keyA = (await env.prisma.attachment.findUniqueOrThrow({ where: { id: a.id } })).storageKey;
    const keyB = (await env.prisma.attachment.findUniqueOrThrow({ where: { id: b.id } })).storageKey;
    expect(existsSync(stored(keyA))).toBe(true);

    await env.as(member).delete(`/api/cards/${cardId}`).expect(204);
    await waitFor(async () => !existsSync(stored(keyA)));
    expect(existsSync(stored(keyB))).toBe(true);

    await env.as(member).delete(`/api/boards/${board.id}`).expect(204);
    await waitFor(async () => !existsSync(stored(keyB)));

    const b2 = await env.board(member, ws);
    const c3 = await env.card(member, b2.columns[0].id);
    const [c] = (await upload(member, c3.id, [[PNG, 'c.png']]).expect(201)).body;
    const keyC = (await env.prisma.attachment.findUniqueOrThrow({ where: { id: c.id } })).storageKey;
    await env.as(owner).delete(`/api/workspaces/${ws}`).send({ confirmName: 'WS' }).expect(204);
    await waitFor(async () => !existsSync(stored(keyC)));
  });
});
