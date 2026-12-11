import { config } from 'dotenv';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../.env') });
process.env.DATABASE_URL = (process.env.DATABASE_URL ?? '').replace(/\/taskflow\?/, '/taskflow_test?');
process.env.THROTTLE_AUTH_LIMIT = '10000';
process.env.THROTTLE_DEFAULT_LIMIT = '100000';
// Tách dữ liệu Redis/tệp của test khỏi môi trường dev.
process.env.QUEUE_PREFIX = 'taskflow-test';
process.env.UPLOAD_DIR = resolve(__dirname, '../storage/test-uploads');
process.env.WEBHOOK_ALLOW_PRIVATE = 'true';
process.env.WEBHOOK_BACKOFF_MS = '150';
process.env.WEBHOOK_MAX_ATTEMPTS = '3';
process.env.WEBHOOK_TIMEOUT_MS = '3000';
process.env.EMAIL_COOLDOWN_SECONDS = '0';
process.env.MAILPIT_API = process.env.MAILPIT_API ?? 'http://127.0.0.1:58025';
