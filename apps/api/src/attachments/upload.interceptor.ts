import {
  BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor, PayloadTooLargeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import multer from 'multer';
import { randomUUID } from 'crypto';
import { unlink } from 'fs/promises';
import { config } from '../common/config';
import { AuthUser } from '../common/request-context';
import { AttachmentsService } from './attachments.service';
import { FileStorage } from './storage';

/**
 * Nhận multipart (field `files`). Kiểm tra quyền TRƯỚC khi đọc dữ liệu → người không có quyền không thể
 * đẩy dữ liệu lên đĩa. Giới hạn kích thước/số tệp được multer áp dụng trong lúc stream (không đọc hết vào RAM).
 */
@Injectable()
export class UploadInterceptor implements NestInterceptor {
  constructor(private readonly attachments: AttachmentsService, private readonly storage: FileStorage) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user: AuthUser }>();
    const res = http.getResponse<Response>();
    const cardId = String(req.params.id);
    await this.attachments.assertCanUpload(req.user.id, cardId);

    const upload = multer({
      storage: multer.diskStorage({
        destination: this.storage.tmpDir(),
        filename: (_req, _file, cb) => cb(null, randomUUID()),
      }),
      limits: { fileSize: config.maxFileBytes, files: config.maxFilesPerUpload, fields: 0, parts: config.maxFilesPerUpload },
    }).array('files', config.maxFilesPerUpload);

    await new Promise<void>((resolve, reject) => {
      upload(req, res, (err: unknown) => {
        if (!err) return resolve();
        const files = (req.files as Express.Multer.File[] | undefined) ?? [];
        void Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return reject(new PayloadTooLargeException(`Mỗi tệp tối đa ${Math.round(config.maxFileBytes / 1024 / 1024)} MB`));
          }
          if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_PART_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
            return reject(new BadRequestException(`Tối đa ${config.maxFilesPerUpload} tệp mỗi lần, trong trường "files"`));
          }
          return reject(new BadRequestException(err.message));
        }
        reject(new BadRequestException('Dữ liệu tải lên không hợp lệ'));
      });
    });
    return next.handle();
  }
}
