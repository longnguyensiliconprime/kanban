import {
  Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, StreamableFile, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Ctx, ReqCtx } from '../common/request-context';
import { AttachmentsService } from './attachments.service';
import { UploadInterceptor } from './upload.interceptor';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/** filename= (ASCII thay thế) + filename*= (UTF-8, RFC 5987). */
function contentDisposition(type: 'inline' | 'attachment', name: string) {
  const ascii = name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

@ApiTags('attachments')
@ApiBearerAuth()
@Controller()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @ApiConsumes('multipart/form-data')
  @UseInterceptors(UploadInterceptor)
  @Post('cards/:id/attachments')
  upload(@ReqCtx() ctx: Ctx, @Id() id: string, @Req() req: Request) {
    const files = ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({
      path: f.path, originalname: f.originalname, size: f.size,
    }));
    return this.attachments.upload(ctx, id, files);
  }

  @Get('cards/:id/attachments')
  list(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.attachments.list(ctx.user.id, id);
  }

  /**
   * Tải về. `?inline=1` chỉ có tác dụng với ảnh/PDF; mọi loại khác luôn là attachment.
   * CSP sandbox + nosniff: kể cả khi mở trực tiếp, nội dung không thể chạy script trong origin của app.
   */
  @Get('attachments/:id/download')
  async download(@ReqCtx() ctx: Ctx, @Id() id: string, @Query('inline') inline: string | undefined, @Res({ passthrough: true }) res: Response) {
    const { attachment: a, stream, previewable } = await this.attachments.open(ctx.user.id, id);
    const disposition = inline === '1' && previewable ? 'inline' : 'attachment';
    res.set({
      'Content-Type': a.mimeType,
      'Content-Length': String(a.size),
      'Content-Disposition': contentDisposition(disposition, a.filename),
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    return new StreamableFile(stream);
  }

  @HttpCode(204)
  @Delete('attachments/:id')
  remove(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.attachments.remove(ctx, id);
  }

  @Get('workspaces/:id/storage')
  usage(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.attachments.usage(ctx.user.id, id);
  }
}
