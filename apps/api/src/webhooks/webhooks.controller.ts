import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, ReqCtx, SessionOnly } from '../common/request-context';
import { WEBHOOK_EVENTS } from './webhook-events';
import { CreateWebhookDto, DeliveriesQuery, UpdateWebhookDto, WebhooksService } from './webhooks.service';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/** Quản lý webhook chỉ qua phiên đăng nhập (token không thể tạo đường xuất dữ liệu mới). */
@ApiTags('webhooks')
@ApiBearerAuth()
@SessionOnly()
@Controller()
export class WebhooksController {
  constructor(private readonly hooks: WebhooksService) {}

  @Get('webhook-events')
  events() {
    return WEBHOOK_EVENTS;
  }

  @Get('workspaces/:id/webhooks')
  list(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.list(ctx.user.id, id);
  }

  @Post('workspaces/:id/webhooks')
  create(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: CreateWebhookDto) {
    return this.hooks.create(ctx, id, dto);
  }

  @Get('webhooks/:id')
  get(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.get(ctx.user.id, id);
  }

  @Patch('webhooks/:id')
  update(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: UpdateWebhookDto) {
    return this.hooks.update(ctx, id, dto);
  }

  @HttpCode(204)
  @Delete('webhooks/:id')
  remove(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.remove(ctx, id);
  }

  @HttpCode(200)
  @Post('webhooks/:id/rotate-secret')
  rotate(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.rotateSecret(ctx, id);
  }

  @HttpCode(202)
  @Post('webhooks/:id/ping')
  ping(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.ping(ctx, id);
  }

  @Get('webhooks/:id/deliveries')
  deliveries(@ReqCtx() ctx: Ctx, @Id() id: string, @Query() q: DeliveriesQuery) {
    return this.hooks.deliveries(ctx.user.id, id, q);
  }

  @HttpCode(202)
  @Post('webhook-deliveries/:id/redeliver')
  redeliver(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.hooks.redeliver(ctx, id);
  }
}
