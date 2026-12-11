import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, ReqCtx, RequireVerifiedEmail, SessionOnly } from '../common/request-context';
import {
  ChangeRoleDto,
  CreateWorkspaceDto,
  DeleteWorkspaceDto,
  TransferOwnershipDto,
  UpdateWorkspaceDto,
} from './dto/workspace.dto';
import { WorkspacesService } from './workspaces.service';

@ApiTags('workspaces')
@ApiBearerAuth()
@Controller('workspaces')
export class WorkspacesController {
  constructor(private readonly ws: WorkspacesService) {}

  @Get()
  list(@ReqCtx() ctx: Ctx) {
    return this.ws.list(ctx.user.id);
  }

  @RequireVerifiedEmail()
  @Post()
  create(@ReqCtx() ctx: Ctx, @Body() dto: CreateWorkspaceDto) {
    return this.ws.create(ctx, dto);
  }

  @Get(':id')
  get(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.ws.get(ctx.user.id, id);
  }

  @Patch(':id')
  rename(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWorkspaceDto) {
    return this.ws.rename(ctx, id, dto);
  }

  @HttpCode(204)
  @SessionOnly()
  @Delete(':id')
  remove(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteWorkspaceDto) {
    return this.ws.remove(ctx, id, dto.confirmName);
  }

  @Get(':id/members')
  members(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.ws.members(ctx.user.id, id);
  }

  @Patch(':id/members/:userId')
  changeRole(
    @ReqCtx() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ChangeRoleDto,
  ) {
    return this.ws.changeRole(ctx, id, userId, dto);
  }

  @HttpCode(204)
  @Delete(':id/members/:userId')
  removeMember(
    @ReqCtx() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.ws.removeMember(ctx, id, userId);
  }

  @HttpCode(204)
  @Post(':id/leave')
  leave(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.ws.leave(ctx, id);
  }

  @HttpCode(204)
  @SessionOnly()
  @Post(':id/transfer-ownership')
  transfer(@ReqCtx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferOwnershipDto) {
    return this.ws.transferOwnership(ctx, id, dto.userId);
  }
}
