import {
  BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EmailTokenType, User } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import { randomToken, safeEqual, sha256 } from '../common/crypto';
import { AnonCtx, Ctx } from '../common/request-context';
import { MailService } from '../mail/mail.service';
import { templates } from '../mail/templates';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto, UpdateProfileDto } from './dto/auth.dto';

const hashPassword = (p: string): Promise<string> => argon2.hash(p, { type: argon2.argon2id, raw: false });
/** Token cũ còn được chấp nhận (không bị coi là tái sử dụng) trong khoảng này sau khi xoay. */
const ROTATION_GRACE_MS = 30_000;

export const publicUser = (u: User) => ({
  id: u.id, email: u.email, name: u.name, locale: u.locale, emailVerified: !!u.emailVerifiedAt,
});
const loc = (u: Pick<User, 'locale'>) => (u.locale === 'en' ? 'en' : 'vi');

/** Thao tác trên phiên hiện tại: bắt buộc là phiên đăng nhập (không phải API token). */
const sid = (ctx: Ctx) => {
  if (!ctx.user.sessionId) throw new UnauthorizedException('Cần phiên đăng nhập');
  return ctx.user.sessionId;
};

/** 423 Locked: tài khoản tạm khóa đăng nhập. */
class AccountLockedException extends HttpException {
  constructor(until: Date) {
    super({
      statusCode: HttpStatus.LOCKED, code: 'ACCOUNT_LOCKED', lockedUntil: until.toISOString(),
      message: 'Tài khoản tạm bị khóa do đăng nhập sai nhiều lần. Hãy thử lại sau hoặc đặt lại mật khẩu.',
    }, HttpStatus.LOCKED);
  }
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: ReturnType<typeof publicUser>;
}

@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async register(dto: RegisterDto, meta: AnonCtx): Promise<AuthResult> {
    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Email đã được sử dụng');
    const passwordHash = await hashPassword(dto.password);
    const { result, user, raw } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: dto.email, name: dto.name, passwordHash, locale: dto.locale ?? 'vi' },
      });
      await this.audit.log(tx, { ...meta, user }, { action: 'auth.register', entityType: 'user', entityId: user.id });
      const raw = await this.createEmailToken(tx, user.id, 'VERIFY_EMAIL');
      await this.audit.log(tx, { ...meta, user }, { action: 'auth.verification_sent', entityType: 'user', entityId: user.id });
      return { result: await this.issue(tx, user, meta), user, raw };
    });
    await this.sendVerification(user, raw);
    return result;
  }

  async login(dto: LoginDto, meta: AnonCtx): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    // Giữ một "lượt thử" NGUYÊN TỬ trước khi kiểm tra mật khẩu: nhiều request song song không thể cùng
    // vượt qua kiểm tra khóa. Tài khoản đang khóa → không có lượt nào, từ chối cả khi mật khẩu đúng.
    let attempt = 0;
    if (user) {
      const rows = await this.prisma.$queryRaw<{ failedLoginCount: number }[]>`
        UPDATE "User" SET "failedLoginCount" = "failedLoginCount" + 1
        WHERE id = ${user.id} AND ("lockedUntil" IS NULL OR "lockedUntil" <= now())
        RETURNING "failedLoginCount"`;
      if (!rows.length) return this.rejectLocked(user, meta);
      attempt = rows[0].failedLoginCount;
      // Đã có đủ lượt đang/đã thử trong cửa sổ này → khóa luôn, không kiểm tra mật khẩu nữa.
      if (attempt > config.lockoutThreshold) return this.lock(user, meta);
    }
    // Luôn chạy verify để thời gian phản hồi không tiết lộ email có tồn tại hay không.
    const hash = user?.passwordHash ?? (await (this.dummyHash ??= hashPassword(randomToken())));
    const ok = await argon2.verify(hash, dto.password).catch(() => false);
    if (!user || !ok) {
      await this.audit.log(this.prisma, { ...meta, user: user ?? undefined }, {
        action: 'auth.login_failed',
        entityType: 'user',
        entityId: user?.id,
        metadata: { email: dto.email },
      });
      if (user && attempt >= config.lockoutThreshold) return this.lock(user, meta);
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng');
    }
    return this.prisma.$transaction(async (tx) => {
      // Trong cùng transaction: chỉ đặt lại bộ đếm khi tài khoản chưa bị khóa bởi request song song.
      const { count } = await tx.user.updateMany({
        where: { id: user.id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
      if (!count) return this.rejectLocked(user, meta);
      await this.audit.log(tx, { ...meta, user }, { action: 'auth.login', entityType: 'user', entityId: user.id });
      return this.issue(tx, user, meta);
    });
  }

  /** Xoay vòng refresh token. Phát hiện token bị dùng lại → thu hồi cả phiên. */
  async refresh(rawToken: string | undefined, meta: AnonCtx): Promise<AuthResult> {
    const parsed = this.parseRefresh(rawToken);
    if (!parsed) throw new UnauthorizedException('Phiên không hợp lệ');
    const session = await this.prisma.session.findUnique({ where: { id: parsed.sessionId }, include: { user: true } });
    if (!session || session.revokedAt || session.expiresAt < new Date()) {
      throw new UnauthorizedException('Phiên đã hết hạn');
    }
    const hash = sha256(parsed.secret);
    if (!safeEqual(hash, session.refreshTokenHash)) {
      const withinGrace =
        session.prevTokenHash &&
        safeEqual(hash, session.prevTokenHash) &&
        session.rotatedAt &&
        Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;
      if (withinGrace) {
        // Tab khác vừa xoay token; cookie mới đã được trình duyệt lưu, client chỉ cần thử lại.
        throw new ConflictException('Token vừa được làm mới, hãy thử lại');
      }
      await this.prisma.$transaction(async (tx) => {
        await tx.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
        await this.audit.log(tx, { ...meta, user: session.user }, {
          action: 'auth.refresh_reuse_detected',
          entityType: 'session',
          entityId: session.id,
        });
      });
      throw new UnauthorizedException('Phiên không hợp lệ');
    }
    const secret = randomToken();
    const updated = await this.prisma.session.update({
      where: { id: session.id },
      data: {
        refreshTokenHash: sha256(secret),
        prevTokenHash: session.refreshTokenHash,
        rotatedAt: new Date(),
        lastUsedAt: new Date(),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return {
      accessToken: await this.signAccess(session.user.id, session.id),
      refreshToken: `${session.id}.${secret}`,
      refreshExpiresAt: updated.expiresAt,
      user: publicUser(session.user),
    };
  }

  async logout(ctx: Ctx) {
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({ where: { id: sid(ctx), revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, ctx, { action: 'auth.logout', entityType: 'session', entityId: ctx.user.sessionId });
    });
    this.realtime.disconnectSessions([sid(ctx)]);
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return publicUser(user);
  }

  async updateProfile(ctx: Ctx, dto: UpdateProfileDto) {
    const user = await this.prisma.user.update({ where: { id: ctx.user.id }, data: dto });
    return publicUser(user);
  }

  /** Đổi mật khẩu → thu hồi mọi phiên khác (giữ phiên hiện tại). */
  async changePassword(ctx: Ctx, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (!(await argon2.verify(user.passwordHash, dto.currentPassword).catch(() => false))) {
      await this.audit.log(this.prisma, ctx, { action: 'auth.password_change_failed', entityType: 'user', entityId: user.id });
      throw new BadRequestException('Mật khẩu hiện tại không đúng');
    }
    if (dto.currentPassword === dto.newPassword) throw new BadRequestException('Mật khẩu mới phải khác mật khẩu cũ');
    const passwordHash = await hashPassword(dto.newPassword);
    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const others = await this.activeSessionIds(tx, user.id, sid(ctx));
      const { count } = await tx.session.updateMany({
        where: { id: { in: others } },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(tx, ctx, {
        action: 'auth.password_changed',
        entityType: 'user',
        entityId: user.id,
        metadata: { revokedSessions: count },
      });
      return others;
    });
    this.realtime.disconnectSessions(revoked);
  }

  async listSessions(ctx: Ctx) {
    const sessions = await this.prisma.session.findMany({
      where: { userId: ctx.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, userAgent: true, ip: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    return sessions.map((s) => ({ ...s, current: s.id === ctx.user.sessionId }));
  }

  async revokeSession(ctx: Ctx, sessionId: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.session.updateMany({
        where: { id: sessionId, userId: ctx.user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!count) throw new NotFoundException('Phiên không tồn tại');
      await this.audit.log(tx, ctx, { action: 'auth.session_revoked', entityType: 'session', entityId: sessionId });
    });
    this.realtime.disconnectSessions([sessionId]);
  }

  async revokeOtherSessions(ctx: Ctx) {
    const ids = await this.prisma.$transaction(async (tx) => {
      const ids = await this.activeSessionIds(tx, ctx.user.id, sid(ctx));
      const { count } = await tx.session.updateMany({ where: { id: { in: ids } }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, ctx, {
        action: 'auth.sessions_revoked_all',
        entityType: 'session',
        metadata: { count },
      });
      return ids;
    });
    this.realtime.disconnectSessions(ids);
  }

  // ---- Xác thực email ----------------------------------------------------------

  async verifyEmail(token: string, meta: AnonCtx) {
    const user = await this.prisma.$transaction(async (tx) => {
      const t = await this.consumeEmailToken(tx, token, 'VERIFY_EMAIL');
      const user = await tx.user.findUniqueOrThrow({ where: { id: t.userId } });
      if (user.emailVerifiedAt) return user;
      const updated = await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
      await this.audit.log(tx, { ...meta, user }, { action: 'auth.email_verified', entityType: 'user', entityId: user.id });
      return updated;
    });
    return { emailVerified: !!user.emailVerifiedAt };
  }

  async resendVerification(ctx: Ctx) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (user.emailVerifiedAt) throw new BadRequestException('Email đã được xác thực');
    const last = await this.prisma.emailToken.findFirst({
      where: { userId: user.id, type: 'VERIFY_EMAIL' }, orderBy: { createdAt: 'desc' },
    });
    if (last && Date.now() - last.createdAt.getTime() < config.emailCooldownSec * 1000) {
      throw new HttpException({ statusCode: 429, message: 'Vui lòng đợi một chút trước khi gửi lại' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const raw = await this.prisma.$transaction(async (tx) => {
      const raw = await this.createEmailToken(tx, user.id, 'VERIFY_EMAIL');
      await this.audit.log(tx, ctx, { action: 'auth.verification_sent', entityType: 'user', entityId: user.id });
      return raw;
    });
    await this.sendVerification(user, raw);
  }

  // ---- Quên / đặt lại mật khẩu -------------------------------------------------

  /**
   * Luôn trả về ngay như nhau dù email có tồn tại hay không (không dò được tài khoản);
   * phần việc thật chạy nền để thời gian phản hồi cũng không khác nhau.
   */
  forgotPassword(email: string, meta: AnonCtx) {
    void (async () => {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) return;
      // Giới hạn theo tài khoản: không cho liên tục vô hiệu link hợp lệ của nạn nhân / spam hộp thư.
      const last = await this.prisma.emailToken.findFirst({ where: { userId: user.id, type: 'RESET_PASSWORD' }, orderBy: { createdAt: 'desc' } });
      if (last && Date.now() - last.createdAt.getTime() < config.emailCooldownSec * 1000) return;
      const raw = await this.prisma.$transaction(async (tx) => {
        const raw = await this.createEmailToken(tx, user.id, 'RESET_PASSWORD');
        await this.audit.log(tx, { ...meta, user }, { action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id });
        return raw;
      });
      await this.mail.send(user.email, templates.resetPassword(loc(user), user.name, this.link('reset-password', raw), config.resetPasswordTtlMinutes));
    })().catch((e) => this.log.error(`forgotPassword: ${(e as Error).message}`));
  }

  /** Đặt lại mật khẩu bằng link: dùng một lần, mở khóa đăng nhập, thu hồi MỌI phiên. */
  async resetPassword(dto: ResetPasswordDto, meta: AnonCtx) {
    const passwordHash = await hashPassword(dto.password);
    const revoked = await this.prisma.$transaction(async (tx) => {
      const t = await this.consumeEmailToken(tx, dto.token, 'RESET_PASSWORD');
      const user = await tx.user.findUniqueOrThrow({ where: { id: t.userId } });
      await tx.user.update({
        where: { id: user.id },
        // Nhận được email đặt lại = chứng minh sở hữu email.
        data: { passwordHash, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
      });
      const ids = await this.activeSessionIds(tx, user.id);
      await tx.session.updateMany({ where: { id: { in: ids } }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, { ...meta, user }, {
        action: 'auth.password_reset', entityType: 'user', entityId: user.id,
        metadata: { revokedSessions: ids.length, unlocked: !!user.lockedUntil },
      });
      return ids;
    });
    this.realtime.disconnectSessions(revoked);
  }

  // ---------------------------------------------------------------------------

  /** Khóa tạm (một lần duy nhất dù nhiều request đồng thời), ghi audit, gửi email báo chủ tài khoản. */
  private async lock(user: User, meta: AnonCtx): Promise<never> {
    const until = new Date(Date.now() + config.lockoutMinutes * 60_000);
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
      data: { lockedUntil: until, failedLoginCount: 0 },
    });
    if (!count) return this.rejectLocked(user, meta);
    await this.audit.log(this.prisma, { ...meta, user }, {
      action: 'auth.account_locked', entityType: 'user', entityId: user.id,
      metadata: { attempts: config.lockoutThreshold, lockedUntil: until.toISOString() },
    });
    // Link trong email này là trang "quên mật khẩu" (không kèm token).
    await this.mail.send(user.email, templates.accountLocked(loc(user), user.name, until, `${config.webOrigin}/forgot-password`, config.lockoutThreshold));
    throw new AccountLockedException(until);
  }

  private async rejectLocked(user: User, meta: AnonCtx): Promise<never> {
    const { lockedUntil } = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { lockedUntil: true } });
    const until = lockedUntil ?? new Date(Date.now() + config.lockoutMinutes * 60_000);
    await this.audit.log(this.prisma, { ...meta, user }, {
      action: 'auth.login_locked', entityType: 'user', entityId: user.id, metadata: { lockedUntil: until.toISOString() },
    });
    throw new AccountLockedException(until);
  }

  /** Tạo link mới (vô hiệu link cũ cùng loại còn hiệu lực). Trả về token thô — chỉ để gửi email. */
  private async createEmailToken(tx: Tx, userId: string, type: EmailTokenType) {
    await tx.emailToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } });
    const raw = randomToken(32);
    const ttl = type === 'VERIFY_EMAIL' ? config.verifyEmailTtlHours * 3_600_000 : config.resetPasswordTtlMinutes * 60_000;
    await tx.emailToken.create({ data: { userId, type, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + ttl) } });
    return raw;
  }

  /** Đánh dấu đã dùng một cách nguyên tử: hai request cùng token → chỉ một thành công. */
  private async consumeEmailToken(tx: Tx, raw: string, type: EmailTokenType) {
    const t = await tx.emailToken.findUnique({ where: { tokenHash: sha256(raw) } });
    const invalid = new BadRequestException({ statusCode: 400, code: 'TOKEN_INVALID', message: 'Link không hợp lệ, đã hết hạn hoặc đã được sử dụng' });
    if (!t || t.type !== type) throw invalid;
    const { count } = await tx.emailToken.updateMany({
      where: { id: t.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() },
    });
    if (count !== 1) throw invalid;
    return t;
  }

  private async sendVerification(user: User, raw: string) {
    await this.mail.send(user.email, templates.verifyEmail(loc(user), user.name, this.link('verify-email', raw), config.verifyEmailTtlHours));
  }

  /** Token đặt trong #fragment: không xuất hiện trong log máy chủ hay header Referer. */
  private link(path: string, raw: string) {
    return `${config.webOrigin}/${path}#token=${raw}`;
  }

  private async activeSessionIds(tx: Tx, userId: string, exceptId?: string) {
    const rows = await tx.session.findMany({
      where: { userId, revokedAt: null, ...(exceptId && { id: { not: exceptId } }) }, select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  private async issue(tx: Tx, user: User, meta: AnonCtx): Promise<AuthResult> {
    const secret = randomToken();
    const expiresAt = new Date(Date.now() + config.refreshTtlDays * 86_400_000);
    const session = await tx.session.create({
      data: { userId: user.id, refreshTokenHash: sha256(secret), ip: meta.ip, userAgent: meta.userAgent, expiresAt },
    });
    return {
      accessToken: await this.signAccess(user.id, session.id),
      refreshToken: `${session.id}.${secret}`,
      refreshExpiresAt: expiresAt,
      user: publicUser(user),
    };
  }

  private signAccess(userId: string, sessionId: string) {
    return this.jwt.signAsync({ sub: userId, sid: sessionId });
  }

  private parseRefresh(raw?: string) {
    if (!raw || typeof raw !== 'string') return null;
    const i = raw.indexOf('.');
    if (i <= 0) return null;
    const sessionId = raw.slice(0, i);
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
    return { sessionId, secret: raw.slice(i + 1) };
  }
}
