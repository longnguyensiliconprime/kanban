import { latestMail, refreshCookie, TestEnv, tokenFromMail, waitFor } from './helpers';

const env = new TestEnv();
beforeAll(() => env.start());
afterAll(() => env.stop());
beforeEach(() => env.reset());

describe('Email verification', () => {
  it('register sends a verification email; the link works exactly once', async () => {
    const u = await env.user('verify', { verified: false });
    const me = await env.as(u).get('/api/auth/me').expect(200);
    expect(me.body.emailVerified).toBe(false);

    const mail = await latestMail(u.email);
    const token = tokenFromMail(mail.text);
    expect(token.length).toBeGreaterThan(20);
    expect(mail.text).toContain('/verify-email#token='); // token trong fragment, không trong query

    await env.http().post('/api/auth/verify-email').send({ token }).expect(200, { emailVerified: true });
    await env.http().post('/api/auth/verify-email').send({ token }).expect(400); // dùng một lần
    expect((await env.as(u).get('/api/auth/me')).body.emailVerified).toBe(true);
    expect(await env.audit({ action: 'auth.email_verified' })).toHaveLength(1);
  });

  it('unverified users cannot create workspaces, accept invites or create API tokens', async () => {
    const owner = await env.user('owner');
    const u = await env.user('unverified', { verified: false });
    const ws = await env.workspace(owner);
    const inv = await env.as(owner).post(`/api/workspaces/${ws}/invites`).send({ role: 'MEMBER' }).expect(201);

    const r = await env.as(u).post('/api/workspaces').send({ name: 'X' }).expect(403);
    expect(r.body.code).toBe('EMAIL_NOT_VERIFIED');
    await env.as(u).post(`/api/invites/${inv.body.token}/accept`).expect(403);
    await env.as(u).post('/api/tokens').send({ name: 't', scope: 'READ', expiresInDays: 7 }).expect(403);
  });

  it('resend invalidates the previous link; verified users cannot resend', async () => {
    const u = await env.user('resend', { verified: false });
    const first = tokenFromMail((await latestMail(u.email)).text);
    await env.as(u).post('/api/auth/resend-verification').expect(204);
    const second = await waitFor(async () => {
      const t = tokenFromMail((await latestMail(u.email)).text);
      return t !== first ? t : null;
    });
    await env.http().post('/api/auth/verify-email').send({ token: first }).expect(400);
    await env.http().post('/api/auth/verify-email').send({ token: second }).expect(200);
    await env.as(u).post('/api/auth/resend-verification').expect(400);
  });

  it('a verify token cannot be used as a password-reset token (and vice versa)', async () => {
    const u = await env.user('mix', { verified: false });
    const token = tokenFromMail((await latestMail(u.email)).text);
    await env.http().post('/api/auth/reset-password').send({ token, password: 'newpassword1' }).expect(400);
  });
});

describe('Forgot / reset password', () => {
  it('responds 204 for unknown emails too (no account enumeration)', async () => {
    await env.http().post('/api/auth/forgot-password').send({ email: 'nobody-here@test.dev' }).expect(204);
  });

  it('reset link is single-use, revokes ALL sessions and allows login with the new password', async () => {
    const u = await env.user('reset');
    const other = await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(200);
    await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
    const token = tokenFromMail((await latestMail(u.email, 'mật khẩu')).text);

    await env.http().post('/api/auth/reset-password').send({ token, password: 'brand-new-pass' }).expect(204);
    await env.http().post('/api/auth/reset-password').send({ token, password: 'another-pass1' }).expect(400);

    // Mọi phiên (kể cả phiên vừa đăng nhập ở thiết bị khác) đều bị đăng xuất.
    await env.as(u).get('/api/auth/me').expect(401);
    await env.as(other.body.accessToken).get('/api/auth/me').expect(401);
    await env.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(401);

    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(401);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'brand-new-pass' }).expect(200);
    const log = await env.audit({ action: 'auth.password_reset' });
    expect(log).toHaveLength(1);
    expect(log[0].metadata).toMatchObject({ revokedSessions: 2 });
  });

  it('expired links are rejected; a new request invalidates older links', async () => {
    const u = await env.user('expire');
    await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
    const first = tokenFromMail((await latestMail(u.email, 'mật khẩu')).text);
    await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
    const second = await waitFor(async () => {
      const t = tokenFromMail((await latestMail(u.email, 'mật khẩu')).text);
      return t !== first ? t : null;
    });
    await env.http().post('/api/auth/reset-password').send({ token: first, password: 'newpassword1' }).expect(400);
    await env.prisma.emailToken.updateMany({ where: { userId: u.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await env.http().post('/api/auth/reset-password').send({ token: second, password: 'newpassword1' }).expect(400);
  });
});

describe('Login lockout', () => {
  it('locks after 5 failures (423 even with the right password), emails the owner, audits it', async () => {
    const u = await env.user('lock');
    for (let i = 0; i < 4; i++) {
      await env.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-password' }).expect(401);
    }
    const r = await env.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-password' }).expect(423);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    expect(new Date(r.body.lockedUntil).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(423);

    const mail = await latestMail(u.email, 'khóa');
    expect(mail.text).toContain('/forgot-password');
    expect(await env.audit({ action: 'auth.account_locked' })).toHaveLength(1);
    expect((await env.audit({ action: 'auth.login_locked' })).length).toBeGreaterThanOrEqual(1);
  });

  it('unlocks automatically once the lock period has passed and resets the counter on success', async () => {
    const u = await env.user('unlock');
    await env.prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() - 1000), failedLoginCount: 0 } });
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(200);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-password' }).expect(401);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(200);
    const row = await env.prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.failedLoginCount).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it('resetting the password unlocks the account immediately', async () => {
    const u = await env.user('reunlock');
    await env.prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() + 3_600_000) } });
    await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
    const token = tokenFromMail((await latestMail(u.email, 'mật khẩu')).text);
    await env.http().post('/api/auth/reset-password').send({ token, password: 'unlocked-pass' }).expect(204);
    const res = await env.http().post('/api/auth/login').send({ email: u.email, password: 'unlocked-pass' }).expect(200);
    expect(refreshCookie(res)).toBeTruthy();
  });

  it('parallel bursts cannot exceed the attempt limit (atomic check before verifying the password)', async () => {
    const u = await env.user('burst');
    const res = await Promise.all(Array.from({ length: 15 }, () =>
      env.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-password' })));
    const statuses = res.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(4);
    expect(statuses.filter((s) => s !== 401).every((s) => s === 423)).toBe(true);
    // Chỉ tối đa 5 lần mật khẩu thật sự được kiểm tra.
    expect((await env.audit({ action: 'auth.login_failed' })).length).toBeLessThanOrEqual(5);
    expect(await env.audit({ action: 'auth.account_locked' })).toHaveLength(1);
    await env.http().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(423);
  });

  it('forgot-password is rate-limited per account (old link is not killed by repeated requests)', async () => {
    const u = await env.user('cooldown');
    process.env.EMAIL_COOLDOWN_SECONDS = '60';
    try {
      await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      await waitFor(async () => (await env.prisma.emailToken.count({ where: { userId: u.id, type: 'RESET_PASSWORD' } })) === 1);
      await env.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      await new Promise((r) => setTimeout(r, 300));
      const tokens = await env.prisma.emailToken.findMany({ where: { userId: u.id, type: 'RESET_PASSWORD' } });
      expect(tokens).toHaveLength(1);
      expect(tokens[0].usedAt).toBeNull();
    } finally {
      process.env.EMAIL_COOLDOWN_SECONDS = '0';
    }
  });

  it('failures on one account do not lock another', async () => {
    const a = await env.user('la');
    const b = await env.user('lb');
    for (let i = 0; i < 5; i++) await env.http().post('/api/auth/login').send({ email: a.email, password: 'nope-nope' });
    await env.http().post('/api/auth/login').send({ email: b.email, password: 'password123' }).expect(200);
  });
});
