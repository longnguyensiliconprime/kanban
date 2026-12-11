import { execSync } from 'child_process';
import { resolve } from 'path';

export default function globalSetup() {
  require('./setup-env');
  if (!process.env.DATABASE_URL?.includes('taskflow_test')) throw new Error('Refusing to run tests on non-test DB');
  execSync('npx prisma migrate deploy', { cwd: resolve(__dirname, '..'), env: process.env, stdio: 'ignore' });
}
