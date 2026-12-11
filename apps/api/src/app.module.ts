import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { JwtAuthGuard, JwtStrategy } from './auth/jwt.strategy';
import { BoardsController, CardsController } from './boards/boards.controller';
import { BoardsService } from './boards/boards.service';
import { CardsService } from './boards/cards.service';
import { AccessService } from './common/access.service';
import { config } from './common/config';
import { HealthController } from './health.controller';
import { InvitesController } from './invites/invites.controller';
import { InvitesService } from './invites/invites.service';
import { PrismaModule } from './prisma/prisma.service';
import { WorkspacesController } from './workspaces/workspaces.controller';
import { WorkspacesService } from './workspaces/workspaces.service';

@Module({
  imports: [
    PrismaModule,
    PassportModule,
    JwtModule.register({
      secret: config.jwtSecret,
      signOptions: { expiresIn: config.accessTtl, algorithm: 'HS256' },
    }),
    // Lưu bộ đếm trong bộ nhớ (đủ cho 1 instance). Khi scale ngang: dùng storage Redis.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.throttleDefaultLimit }]),
  ],
  controllers: [
    HealthController, AuthController, WorkspacesController, InvitesController,
    BoardsController, CardsController, AuditController,
  ],
  providers: [
    AuthService, JwtStrategy, AuditService, AccessService, WorkspacesService, InvitesService, BoardsService, CardsService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
