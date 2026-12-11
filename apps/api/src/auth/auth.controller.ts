import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { config } from '../common/config';
import { AnonCtx, AnonReqCtx, Ctx, Public, ReqCtx, SessionOnly } from '../common/request-context';
import { AuthResult, AuthService } from './auth.service';
import { ChangePasswordDto, EmailDto, LoginDto, RegisterDto, ResetPasswordDto, TokenDto, UpdateProfileDto } from './dto/auth.dto';

export const REFRESH_COOKIE = 'tf_rt';
const COOKIE_PATH = '/api/auth';
const authThrottle = { default: { limit: config.throttleAuthLimit, ttl: 60_000 } };

/** Tài khoản/phiên chỉ thao tác qua phiên đăng nhập; API token chỉ được đọc GET /auth/me. */
@ApiTags('auth')
@SessionOnly()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(authThrottle)
  @Post('register')
  async register(@Body() dto: RegisterDto, @AnonReqCtx() meta: AnonCtx, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.register(dto, meta));
  }

  @Public()
  @Throttle(authThrottle)
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @AnonReqCtx() meta: AnonCtx, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(dto, meta));
  }

  /** Refresh token nằm trong cookie httpOnly, SameSite=Strict, path giới hạn ở /api/auth. */
  @Public()
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: Request, @AnonReqCtx() meta: AnonCtx, @Res({ passthrough: true }) res: Response) {
    try {
      return this.respond(res, await this.auth.refresh(req.cookies?.[REFRESH_COOKIE], meta));
    } catch (e) {
      if ((e as { status?: number }).status === 401) this.clearCookie(res);
      throw e;
    }
  }

  @ApiBearerAuth()
  @HttpCode(204)
  @Post('logout')
  async logout(@ReqCtx() ctx: Ctx, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(ctx);
    this.clearCookie(res);
  }

  @ApiBearerAuth()
  @SessionOnly(false)
  @Get('me')
  me(@ReqCtx() ctx: Ctx) {
    return this.auth.me(ctx.user.id);
  }

  @ApiBearerAuth()
  @Patch('me')
  updateMe(@ReqCtx() ctx: Ctx, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(ctx, dto);
  }

  @ApiBearerAuth()
  @Throttle(authThrottle)
  @HttpCode(204)
  @Post('change-password')
  changePassword(@ReqCtx() ctx: Ctx, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(ctx, dto);
  }

  @ApiBearerAuth()
  @Get('sessions')
  sessions(@ReqCtx() ctx: Ctx) {
    return this.auth.listSessions(ctx);
  }

  @ApiBearerAuth()
  @HttpCode(204)
  @Delete('sessions')
  revokeOthers(@ReqCtx() ctx: Ctx) {
    return this.auth.revokeOtherSessions(ctx);
  }

  @ApiBearerAuth()
  @HttpCode(204)
  @Delete('sessions/:id')
  revoke(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.auth.revokeSession(ctx, id);
  }

  // ---- Xác thực email, quên mật khẩu -----------------------------------------

  @Public()
  @Throttle(authThrottle)
  @HttpCode(200)
  @Post('verify-email')
  verifyEmail(@Body() dto: TokenDto, @AnonReqCtx() meta: AnonCtx) {
    return this.auth.verifyEmail(dto.token, meta);
  }

  @ApiBearerAuth()
  @Throttle(authThrottle)
  @HttpCode(204)
  @Post('resend-verification')
  resendVerification(@ReqCtx() ctx: Ctx) {
    return this.auth.resendVerification(ctx);
  }

  /** Luôn 204 (không tiết lộ email có tồn tại hay không). */
  @Public()
  @Throttle(authThrottle)
  @HttpCode(204)
  @Post('forgot-password')
  forgotPassword(@Body() dto: EmailDto, @AnonReqCtx() meta: AnonCtx) {
    this.auth.forgotPassword(dto.email, meta);
  }

  @Public()
  @Throttle(authThrottle)
  @HttpCode(204)
  @Post('reset-password')
  async resetPassword(@Body() dto: ResetPasswordDto, @AnonReqCtx() meta: AnonCtx, @Res({ passthrough: true }) res: Response) {
    await this.auth.resetPassword(dto, meta);
    this.clearCookie(res);
  }

  private respond(res: Response, r: AuthResult) {
    res.cookie(REFRESH_COOKIE, r.refreshToken, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: r.refreshExpiresAt,
    });
    return { accessToken: r.accessToken, user: r.user };
  }

  private clearCookie(res: Response) {
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH, httpOnly: true, sameSite: 'strict', secure: config.isProd });
  }
}
