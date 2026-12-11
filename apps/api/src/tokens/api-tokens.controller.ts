import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, ReqCtx, RequireVerifiedEmail, SessionOnly } from '../common/request-context';
import { ApiTokensService, CreateApiTokenDto } from './api-tokens.service';

/** Quản lý API token chỉ qua phiên đăng nhập: token không thể tạo/thu hồi token. */
@ApiTags('api-tokens')
@ApiBearerAuth()
@SessionOnly()
@Controller('tokens')
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get()
  list(@ReqCtx() ctx: Ctx) {
    return this.tokens.list(ctx.user.id);
  }

  @RequireVerifiedEmail()
  @Post()
  create(@ReqCtx() ctx: Ctx, @Body() dto: CreateApiTokenDto) {
    return this.tokens.create(ctx, dto);
  }

  @HttpCode(204)
  @Delete(':id')
  revoke(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.tokens.revoke(ctx, id);
  }
}
