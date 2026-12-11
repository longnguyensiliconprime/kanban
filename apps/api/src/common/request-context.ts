import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';

export interface AuthUser {
  id: string;
  email: string;
  sessionId: string;
}

/** Thông tin về người thực hiện + nguồn request, dùng cho audit log. */
export interface Ctx {
  user: AuthUser;
  ip?: string;
  userAgent?: string;
}

export interface AnonCtx {
  ip?: string;
  userAgent?: string;
}

export const requestMeta = (req: Request): AnonCtx => ({
  ip: req.ip,
  userAgent: req.headers['user-agent']?.slice(0, 300),
});

export const ReqCtx = createParamDecorator((_: unknown, context: ExecutionContext): Ctx => {
  const req = context.switchToHttp().getRequest<Request & { user: AuthUser }>();
  return { user: req.user, ...requestMeta(req) };
});

export const AnonReqCtx = createParamDecorator((_: unknown, context: ExecutionContext): AnonCtx => {
  return requestMeta(context.switchToHttp().getRequest<Request>());
});

export const IS_PUBLIC = 'isPublic';
/** Bỏ qua JwtAuthGuard toàn cục. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
