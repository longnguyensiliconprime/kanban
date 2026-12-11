import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { config } from '../common/config';
import { QueueService } from '../queue/queue.service';
import { Mail } from './templates';

interface EmailJob extends Mail { to: string }

/** Gửi email qua hàng đợi (thử lại 5 lần, backoff lũy thừa) → SMTP (local: Mailpit). */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly log = new Logger('Mail');
  private transporter?: Transporter;

  constructor(private readonly queues: QueueService) {}

  onModuleInit() {
    this.queues.process<EmailJob>('email', async (job) => {
      await this.transport().sendMail({
        from: config.mailFrom, to: job.data.to, subject: job.data.subject, text: job.data.text, html: job.data.html,
      });
    }, { concurrency: 3 });
  }

  async send(to: string, mail: Mail) {
    try {
      await this.queues.add<EmailJob>('email', 'send', { to, ...mail }, {
        attempts: 5, backoff: { type: 'exponential', delay: 5_000 },
        // Nội dung email chứa link đặt lại/xác thực: không giữ lại trong Redis sau khi xử lý xong.
        removeOnComplete: true, removeOnFail: { age: 3600 },
      });
    } catch (e) {
      // Không làm hỏng request gốc (vd. đăng ký) chỉ vì hàng đợi tạm lỗi.
      this.log.error(`Không đưa được email vào hàng đợi: ${(e as Error).message}`);
    }
  }

  private transport() {
    this.transporter ??= createTransport({
      host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure,
      auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
    });
    return this.transporter;
  }
}
