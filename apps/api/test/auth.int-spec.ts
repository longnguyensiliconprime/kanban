import { refreshCookie, TestEnv } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());
beforeEach(() => env.reset());

describe('Auth & sessions', () => {
  it('register sets httpOnly strict refresh cookie and never returns password hash', async () => {
    const res = await env.http().post('/api/auth/register')
      .send({ email: ' Alice@Test.dev ', name: 'Alice', password: 'password123' }).expect(201);
    expect(res.body.user).toEqual({ id: expect.any(String), email: 'alice@test.dev', name: 'Alice', locale: 'vi', emailVerified: false });
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/auth/);
  });

  it('rejects duplicate email, weak password and unknown fields', async () => {
    const a = await env.user('a');
    await env.http().post('/api/auth/register').send({ email: a.email.toUpperCase(), name: 'x', password: 'password123' }).expect(409);
    await env.http().post('/api/auth/register').send({ email: 'b@test.dev', name: 'x', password: 'short' }).expect(400);
    await env.http().post('/api/auth/register')
      .send({ email: 'c@test.dev', name: 'x', password: 'password123', role: 'OWNER' }).expect(400);
  });

  it('failed login is audited with a generic error', async () => {
    const u = await env.user('a');
    const r1 = await env.http().post('/api/auth/login').send({ email: u.email, password: 'wrongpass1' }).expect(401);
    const r2 = await env.http().post('/api/auth/login').send({ email: 'nobody@test.dev', password: 'wrongpass1' }).expect(401);
    expect(r1.body.message).toEqual(r2.body.message);
    const logs = await env.audit({ action: 'auth.login_failed' });
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ category: 'SECURITY', actorId: u.id });
    expect(JSON.stringify(logs)).not.toContain('wrongpass1');
  });

  it('requires auth on protected routes', async () => {
    await env.http().get('/api/workspaces').expect(401);
    await env.http().get('/api/workspaces').set('Authorization', 'Bearer garbage').expect(401);
  });

  it('refresh rotates the token; reusing an old token (after grace) revokes the session', async () => {
    const u = await env.user('a');
    const r1 = await env.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(200);
    const newCookie = refreshCookie(r1);
    expect(newCookie).not.toEqual(u.cookie);

    // Trong thời gian grace: token cũ → 409 (client thử lại), phiên không bị thu hồi.
    await env.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(409);
    await env.http().get('/api/auth/me').set('Authorization', `Bearer ${r1.body.accessToken}`).expect(200);

    // Hết grace → bị coi là token bị đánh cắp.
    await env.prisma.session.updateMany({ data: { rotatedAt: new Date(Date.now() - 60_000) } });
    await env.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(401);
    await env.http().post('/api/auth/refresh').set('Cookie', newCookie).expect(401);
    await env.http().get('/api/auth/me').set('Authorization', `Bearer ${r1.body.accessToken}`).expect(401);
    expect(await env.audit({ action: 'auth.refresh_reuse_detected' })).toHaveLength(1);
  });

  it('logout revokes the access token immediately', async () => {
    const u = await env.user('a');
    await env.as(u).post('/api/auth/logout').expect(204);
    await env.as(u).get('/api/auth/me').expect(401);
    await env.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(401);
  });

  it('change password requires current password and revokes other sessions only', async () => {
    const u = await env.user('a');
    const other = await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(200);
    await env.as(u).post('/api/auth/change-password').send({ currentPassword: 'nope-nope', newPassword: 'newpassword1' }).expect(400);
    await env.as(u).post('/api/auth/change-password').send({ currentPassword: 'password123', newPassword: 'newpassword1' }).expect(204);
    await env.as(u).get('/api/auth/me').expect(200);
    await env.http().get('/api/auth/me').set('Authorization', `Bearer ${other.body.accessToken}`).expect(401);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(401);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'newpassword1' }).expect(200);
    const [log] = await env.audit({ action: 'auth.password_changed' });
    expect(log.metadata).toEqual({ revokedSessions: 1 });
  });

  it('lists and revokes sessions; cannot revoke another user\'s session', async () => {
    const u = await env.user('a');
    const v = await env.user('b');
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(200);
    const list = await env.as(u).get('/api/auth/sessions').expect(200);
    expect(list.body).toHaveLength(2);
    expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    const other = list.body.find((s: { current: boolean }) => !s.current);
    await env.as(v).delete(`/api/auth/sessions/${other.id}`).expect(404);
    await env.as(u).delete(`/api/auth/sessions/${other.id}`).expect(204);
    expect((await env.as(u).get('/api/auth/sessions').expect(200)).body).toHaveLength(1);
    const events = await env.as(u).get('/api/auth/security-events').expect(200);
    expect(events.body.items.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['auth.session_revoked', 'auth.login', 'auth.register']),
    );
  });
});
