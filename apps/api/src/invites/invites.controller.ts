import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { config } from '../common/config';
import { Ctx, Public, ReqCtx, RequireVerifiedEmail, SessionOnly } from '../common/request-context';
import { CreateInviteDto } from '../workspaces/dto/workspace.dto';
import { InvitesService } from './invites.service';

const tokenThrottle = { default: { limit: config.throttleAuthLimit * 3, ttl: 60_000 } };

@ApiTags('invites')
@Controller()
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @ApiBearerAuth()
  @Get('workspaces/:id/invites')
  list(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.invites.list(ctx.user.id, id);
  }

  @ApiBearerAuth()
  @Post('workspaces/:id/invites')
  create(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateInviteDto) {
    return this.invites.create(ctx, id, dto);
  }

  @ApiBearerAuth()
  @HttpCode(204)
  @Delete('workspaces/:id/invites/:inviteId')
  revoke(
    @ReqCtx() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('inviteId', ParseUUIDPipe) inviteId: string,
  ) {
    return this.invites.revoke(ctx, id, inviteId);
  }

  @Public()
  @Throttle(tokenThrottle)
  @Get('invites/:token')
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @ApiBearerAuth()
  @Throttle(tokenThrottle)
  @RequireVerifiedEmail()
  @SessionOnly()
  @Post('invites/:token/accept')
  accept(@ReqCtx() ctx: Ctx, @Param('token') token: string) {
    return this.invites.accept(ctx, token);
  }
}
