import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { config } from '../common/config';
import {
  AuthUser, currentRequest, IS_PUBLIC, REQUIRE_VERIFIED, SAFE_METHODS, SESSION_ONLY,
} from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { ApiTokensService, API_TOKEN_PREFIX } from '../tokens/api-tokens.service';

/** Xác thực access token (JWT) + kiểm tra phiên còn hiệu lực. Dùng chung cho HTTP và WebSocket. */
@Injectable()
export class SessionVerifier {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  async verify(token: string): Promise<AuthUser & { name: string; sessionId: string }> {
    let payload: { sub: string; sid: string };
    try {
      payload = await this.jwt.verifyAsync(token, { secret: config.jwtSecret, algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException('Token không hợp lệ hoặc đã hết hạn');
    }
    // Kiểm tra phiên ở mỗi request → thu hồi phiên có tác dụng ngay lập tức.
    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { userId: true, revokedAt: true, expiresAt: true, user: { select: { email: true, name: true, emailVerifiedAt: true } } },
    });
    if (!session || session.userId !== payload.sub || session.revokedAt || session.expiresAt < new Date()) {
      throw new UnauthorizedException('Phiên đã bị thu hồi hoặc hết hạn');
    }
    return {
      id: payload.sub, email: session.user.email, name: session.user.name,
      emailVerified: !!session.user.emailVerifiedAt, sessionId: payload.sid,
    };
  }
}

/**
 * Guard toàn cục:
 * - `Authorization: Bearer <JWT>` → phiên đăng nhập.
 * - `Authorization: Bearer tfp_…` → API token: scope READ chỉ cho GET; endpoint @SessionOnly từ chối token.
 * - @RequireVerifiedEmail → 403 EMAIL_NOT_VERIFIED nếu chưa xác thực.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionVerifier,
    private readonly tokens: ApiTokensService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!bearer) throw new UnauthorizedException('Chưa đăng nhập');

    let user: AuthUser;
    if (bearer.startsWith(API_TOKEN_PREFIX)) {
      user = await this.tokens.authenticate(bearer, req.ip);
      if (this.reflector.getAllAndOverride<boolean>(SESSION_ONLY, targets)) {
        throw new ForbiddenException('Không thể dùng API token cho thao tác này');
      }
      if (user.tokenScope === 'READ' && !SAFE_METHODS.has(req.method)) {
        throw new ForbiddenException('API token chỉ có quyền đọc');
      }
    } else {
      user = await this.sessions.verify(bearer);
    }

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_VERIFIED, targets) && !user.emailVerified) {
      throw new ForbiddenException({ statusCode: 403, code: 'EMAIL_NOT_VERIFIED', message: 'Hãy xác thực email trước khi thực hiện thao tác này' });
    }
    req.user = user;
    const store = currentRequest();
    if (store) store.user = user;
    return true;
  }
}
