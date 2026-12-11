import { createHash } from 'crypto';
import { resolve } from 'path';

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : v === 'true' || v === '1');
const list = (v: string | undefined, d: string[]) => (v ? v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : d);

/** Cấu hình đọc từ biến môi trường mỗi lần truy cập (test có thể đổi giữa chừng). */
export const config = {
  get port() { return num(process.env.PORT, 3101); },
  get jwtSecret() {
    const s = process.env.JWT_ACCESS_SECRET;
    if (!s || s.length < 32) throw new Error('JWT_ACCESS_SECRET must be set (>= 32 chars)');
    return s;
  },
  /** Khóa AES-256 cho dữ liệu cần giải mã lại (secret webhook). Mặc định suy ra từ JWT secret. */
  get encryptionKey(): Buffer {
    const raw = process.env.APP_ENCRYPTION_KEY;
    if (raw) {
      const b = Buffer.from(raw, 'base64');
      if (b.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64');
      return b;
    }
    return createHash('sha256').update(`taskflow-enc:${config.jwtSecret}`).digest();
  },
  get accessTtl() { return num(process.env.ACCESS_TOKEN_TTL_SECONDS, 900); },
  get refreshTtlDays() { return num(process.env.REFRESH_TOKEN_TTL_DAYS, 30); },
  get webOrigin() { return process.env.WEB_ORIGIN ?? 'http://localhost:5191'; },
  get isProd() { return process.env.NODE_ENV === 'production'; },
  get throttleAuthLimit() { return num(process.env.THROTTLE_AUTH_LIMIT, 10); },
  get throttleDefaultLimit() { return num(process.env.THROTTLE_DEFAULT_LIMIT, 300); },

  // ---- Redis / hàng đợi ----
  get redisUrl() { return process.env.REDIS_URL ?? 'redis://127.0.0.1:56379'; },
  /** Tiền tố key BullMQ (test dùng tiền tố riêng để không đụng dữ liệu dev). */
  get queuePrefix() { return process.env.QUEUE_PREFIX ?? 'taskflow'; },
  /** Chạy worker trong cùng tiến trình API (MVP). Tắt khi tách worker riêng. */
  get workersEnabled() { return bool(process.env.WORKERS_ENABLED, true); },

  // ---- Email ----
  get smtpHost() { return process.env.SMTP_HOST ?? '127.0.0.1'; },
  get smtpPort() { return num(process.env.SMTP_PORT, 51025); },
  get smtpSecure() { return bool(process.env.SMTP_SECURE, false); },
  get smtpUser() { return process.env.SMTP_USER || undefined; },
  get smtpPass() { return process.env.SMTP_PASS || undefined; },
  get mailFrom() { return process.env.MAIL_FROM ?? 'TaskFlow <no-reply@taskflow.local>'; },

  // ---- Tài khoản ----
  get verifyEmailTtlHours() { return num(process.env.VERIFY_EMAIL_TTL_HOURS, 24); },
  get resetPasswordTtlMinutes() { return num(process.env.RESET_PASSWORD_TTL_MINUTES, 30); },
  get lockoutThreshold() { return num(process.env.LOCKOUT_THRESHOLD, 5); },
  get lockoutMinutes() { return num(process.env.LOCKOUT_MINUTES, 15); },
  /** Khoảng cách tối thiểu giữa hai email xác thực / đặt lại mật khẩu cho cùng một tài khoản. */
  get emailCooldownSec() { return num(process.env.EMAIL_COOLDOWN_SECONDS, 60); },

  // ---- Đính kèm ----
  get uploadDir() { return resolve(process.env.UPLOAD_DIR ?? resolve(__dirname, '../../storage/uploads')); },
  get maxFileBytes() { return num(process.env.ATTACHMENT_MAX_FILE_BYTES, 10 * 1024 * 1024); },
  get workspaceQuotaBytes() { return num(process.env.ATTACHMENT_WORKSPACE_QUOTA_BYTES, 500 * 1024 * 1024); },
  get maxFilesPerUpload() { return num(process.env.ATTACHMENT_MAX_FILES_PER_UPLOAD, 10); },
  get allowedExtensions() {
    return list(process.env.ATTACHMENT_ALLOWED_EXTENSIONS,
      ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'docx', 'xlsx', 'pptx', 'zip']);
  },

  // ---- Webhook ----
  get webhookAllowPrivate() { return bool(process.env.WEBHOOK_ALLOW_PRIVATE, false); },
  get webhookMaxAttempts() { return num(process.env.WEBHOOK_MAX_ATTEMPTS, 5); },
  get webhookBackoffMs() { return num(process.env.WEBHOOK_BACKOFF_MS, 30_000); },
  get webhookTimeoutMs() { return num(process.env.WEBHOOK_TIMEOUT_MS, 10_000); },
  get webhooksPerWorkspace() { return num(process.env.WEBHOOKS_PER_WORKSPACE, 20); },

  // ---- API token ----
  get apiTokensPerUser() { return num(process.env.API_TOKENS_PER_USER, 20); },
};
