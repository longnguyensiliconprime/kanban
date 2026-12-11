import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';

export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  /** Có khi xác thực bằng phiên đăng nhập (JWT). */
  sessionId?: string;
  /** Có khi xác thực bằng API token cá nhân. */
  tokenId?: string;
  tokenScope?: 'READ' | 'WRITE';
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

/** Ngữ cảnh theo request, truy cập được ở mọi tầng (AccessService, EventsService…). */
export interface RequestStore {
  method: string;
  user?: AuthUser;
  /** Mã tab gửi request (header X-Client-Id) — client bỏ qua sự kiện real-time của chính mình. */
  clientId?: string;
}

export const requestStore = new AsyncLocalStorage<RequestStore>();
export const currentRequest = () => requestStore.getStore();

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requestContextMiddleware(req: Request, _res: Response, next: NextFunction) {
  const cid = req.headers['x-client-id'];
  const clientId = typeof cid === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(cid) ? cid : undefined;
  requestStore.run({ method: req.method, clientId }, next);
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
/** Bỏ qua xác thực. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const SESSION_ONLY = 'sessionOnly';
/** Chỉ cho phép phiên đăng nhập (không cho API token). `SessionOnly(false)` để mở lại ở một handler. */
export const SessionOnly = (value = true) => SetMetadata(SESSION_ONLY, value);

export const REQUIRE_VERIFIED = 'requireVerified';
/** Yêu cầu email đã xác thực. */
export const RequireVerifiedEmail = () => SetMetadata(REQUIRE_VERIFIED, true);
