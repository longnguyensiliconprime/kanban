import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuditService } from './audit.service';
import { AccessService } from '../common/access.service';
import { Policy } from '../common/permissions';
import { ReqCtx, Ctx } from '../common/request-context';

export class AuditQueryDto {
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @IsOptional() @IsEnum(AuditCategory) category?: AuditCategory;
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @IsString() @MaxLength(50) entityType?: string;
  @IsOptional() @IsUUID() entityId?: string;
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @IsUUID() cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller()
export class AuditController {
  constructor(private readonly audit: AuditService, private readonly access: AccessService) {}

  /** Audit log của workspace — chỉ Owner/Admin. */
  @Get('workspaces/:workspaceId/audit-logs')
  async workspaceLogs(
    @ReqCtx() ctx: Ctx,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() q: AuditQueryDto,
  ) {
    const m = await this.access.membership(ctx.user.id, workspaceId);
    if (!Policy.viewAuditLog(m.role)) throw new ForbiddenException('Chỉ Owner/Admin được xem audit log');
    return this.audit.query({ workspaceId }, q);
  }

  /** Sự kiện bảo mật của chính tài khoản (đăng nhập, đổi mật khẩu, thu hồi phiên…). */
  @Get('auth/security-events')
  async mySecurityEvents(@ReqCtx() ctx: Ctx, @Query() q: AuditQueryDto) {
    return this.audit.query({ actorId: ctx.user.id, workspaceId: null, category: 'SECURITY' }, q);
  }
}
