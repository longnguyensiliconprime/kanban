import { config } from 'dotenv';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../.env') });
process.env.DATABASE_URL = (process.env.DATABASE_URL ?? '').replace(/\/taskflow\?/, '/taskflow_test?');
process.env.THROTTLE_AUTH_LIMIT = '10000';
process.env.THROTTLE_DEFAULT_LIMIT = '100000';
