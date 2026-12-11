import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import { randomToken, safeEqual, sha256 } from '../common/crypto';
import { AnonCtx, Ctx } from '../common/request-context';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { ChangePasswordDto, LoginDto, RegisterDto, UpdateProfileDto } from './dto/auth.dto';

const hashPassword = (p: string): Promise<string> => argon2.hash(p, { type: argon2.argon2id, raw: false });
/** Token cũ còn được chấp nhận (không bị coi là tái sử dụng) trong khoảng này sau khi xoay. */
const ROTATION_GRACE_MS = 30_000;

export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, locale: u.locale });

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: ReturnType<typeof publicUser>;
}

@Injectable()
export class AuthService {
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async register(dto: RegisterDto, meta: AnonCtx): Promise<AuthResult> {
    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Email đã được sử dụng');
    const passwordHash = await hashPassword(dto.password);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: dto.email, name: dto.name, passwordHash, locale: dto.locale ?? 'vi' },
      });
      await this.audit.log(tx, { ...meta, user }, { action: 'auth.register', entityType: 'user', entityId: user.id });
      return this.issue(tx, user, meta);
    });
  }

  async login(dto: LoginDto, meta: AnonCtx): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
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
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng');
    }
    return this.prisma.$transaction(async (tx) => {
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
      await tx.session.updateMany({ where: { id: ctx.user.sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, ctx, { action: 'auth.logout', entityType: 'session', entityId: ctx.user.sessionId });
    });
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
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const { count } = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: ctx.user.sessionId } },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(tx, ctx, {
        action: 'auth.password_changed',
        entityType: 'user',
        entityId: user.id,
        metadata: { revokedSessions: count },
      });
    });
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
  }

  async revokeOtherSessions(ctx: Ctx) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.session.updateMany({
        where: { userId: ctx.user.id, revokedAt: null, id: { not: ctx.user.sessionId } },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(tx, ctx, {
        action: 'auth.sessions_revoked_all',
        entityType: 'session',
        metadata: { count },
      });
    });
  }

  // ---------------------------------------------------------------------------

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
