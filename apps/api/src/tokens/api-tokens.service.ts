import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ApiToken, TokenScope } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import { randomToken, sha256 } from '../common/crypto';
import { atLeast } from '../common/permissions';
import { AuthUser, Ctx } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

export const API_TOKEN_PREFIX = 'tfp_';
/** Không ghi lastUsedAt quá dày (mỗi request) để tránh ghi DB liên tục. */
const LAST_USED_RESOLUTION_MS = 60_000;

export class CreateApiTokenDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsEnum(TokenScope) scope: TokenScope;
  /** Hạn dùng tính bằng ngày (1–365). */
  @IsInt() @Min(1) @Max(365) expiresInDays: number;
}

const view = (t: ApiToken) => ({
  id: t.id, name: t.name, prefix: `${API_TOKEN_PREFIX}${t.prefix}…`, scope: t.scope,
  expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt, lastUsedIp: t.lastUsedIp, createdAt: t.createdAt,
  expired: t.expiresAt < new Date(),
});

@Injectable()
export class ApiTokensService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(userId: string) {
    const tokens = await this.prisma.apiToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return tokens.map(view);
  }

  /** Token chỉ trả về đúng một lần ở đây; DB chỉ lưu sha256. */
  async create(ctx: Ctx, dto: CreateApiTokenDto) {
    if (dto.scope === 'WRITE') {
      // Viewer ở mọi workspace → chỉ được token đọc.
      const ms = await this.prisma.membership.findMany({ where: { userId: ctx.user.id }, select: { role: true } });
      if (!ms.some((m) => atLeast(m.role, 'MEMBER'))) {
        throw new BadRequestException('Bạn chỉ có vai trò Viewer nên chỉ tạo được token chỉ đọc');
      }
    }
    const active = await this.prisma.apiToken.count({
      where: { userId: ctx.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (active >= config.apiTokensPerUser) throw new BadRequestException(`Tối đa ${config.apiTokensPerUser} token đang hoạt động`);
    const secret = randomToken(32);
    const raw = `${API_TOKEN_PREFIX}${secret}`;
    return this.prisma.$transaction(async (tx) => {
      const t = await tx.apiToken.create({
        data: {
          userId: ctx.user.id, name: dto.name, scope: dto.scope, prefix: secret.slice(0, 8), tokenHash: sha256(raw),
          expiresAt: new Date(Date.now() + dto.expiresInDays * 86_400_000),
        },
      });
      await this.audit.log(tx, ctx, {
        action: 'token.created', entityType: 'api_token', entityId: t.id,
        metadata: { name: t.name, scope: t.scope, expiresAt: t.expiresAt.toISOString() },
      });
      return { ...view(t), token: raw };
    });
  }

  async revoke(ctx: Ctx, id: string) {
    await this.prisma.$transaction(async (tx) => {
      // Lọc theo userId: token của người khác → 404 (không lộ sự tồn tại).
      const t = await tx.apiToken.findFirst({ where: { id, userId: ctx.user.id, revokedAt: null } });
      if (!t) throw new NotFoundException('Token không tồn tại');
      await tx.apiToken.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, ctx, {
        action: 'token.revoked', entityType: 'api_token', entityId: id, metadata: { name: t.name },
      });
    });
  }

  async authenticate(raw: string, ip?: string): Promise<AuthUser> {
    if (raw.length > 100) throw new UnauthorizedException('API token không hợp lệ');
    const t = await this.prisma.apiToken.findUnique({
      where: { tokenHash: sha256(raw) },
      include: { user: { select: { email: true, emailVerifiedAt: true } } },
    });
    if (!t || t.revokedAt || t.expiresAt < new Date()) throw new UnauthorizedException('API token không hợp lệ hoặc đã hết hạn');
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS || t.lastUsedIp !== (ip ?? null)) {
      await this.prisma.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date(), lastUsedIp: ip ?? null } });
    }
    return {
      id: t.userId, email: t.user.email, emailVerified: !!t.user.emailVerifiedAt,
      tokenId: t.id, tokenScope: t.scope,
    };
  }
}
