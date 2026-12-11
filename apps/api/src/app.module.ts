import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AttachmentsController } from './attachments/attachments.controller';
import { AttachmentsService } from './attachments/attachments.service';
import { FileStorage } from './attachments/storage';
import { UploadInterceptor } from './attachments/upload.interceptor';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard, SessionVerifier } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { BoardsController, CardsController } from './boards/boards.controller';
import { BoardsService } from './boards/boards.service';
import { CardsService } from './boards/cards.service';
import { AccessService } from './common/access.service';
import { config } from './common/config';
import { EventsService } from './events/events.service';
import { HealthController } from './health.controller';
import { InvitesController } from './invites/invites.controller';
import { InvitesService } from './invites/invites.service';
import { MailService } from './mail/mail.service';
import { PrismaModule } from './prisma/prisma.service';
import { QueueModule } from './queue/queue.service';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { ApiTokensController } from './tokens/api-tokens.controller';
import { ApiTokensService } from './tokens/api-tokens.service';
import { WebhooksController } from './webhooks/webhooks.controller';
import { WebhooksService } from './webhooks/webhooks.service';
import { WorkspacesController } from './workspaces/workspaces.controller';
import { WorkspacesService } from './workspaces/workspaces.service';

@Module({
  imports: [
    PrismaModule,
    QueueModule,
    JwtModule.register({
      secret: config.jwtSecret,
      signOptions: { expiresIn: config.accessTtl, algorithm: 'HS256' },
    }),
    // Lưu bộ đếm trong bộ nhớ (đủ cho 1 instance). Khi scale ngang: dùng storage Redis.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.throttleDefaultLimit }]),
  ],
  controllers: [
    HealthController, AuthController, WorkspacesController, InvitesController,
    BoardsController, CardsController, AuditController, AttachmentsController, WebhooksController, ApiTokensController,
  ],
  providers: [
    AuthService, SessionVerifier, ApiTokensService, AuditService, AccessService, WorkspacesService, InvitesService,
    BoardsService, CardsService, MailService, EventsService, RealtimeGateway, WebhooksService,
    FileStorage, AttachmentsService, UploadInterceptor,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
