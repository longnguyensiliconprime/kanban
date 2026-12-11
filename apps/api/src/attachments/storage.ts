import { Injectable } from '@nestjs/common';
import { createReadStream } from 'fs';
import { mkdir, readdir, rename, rm, stat, unlink } from 'fs/promises';
import { join } from 'path';
import { config } from '../common/config';

const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

/**
 * Lưu tệp trên đĩa local, ngoài web root (UPLOAD_DIR). Key do server sinh (`<workspaceId>/<uuid>`),
 * không bao giờ dùng tên tệp của người dùng → không có path traversal.
 * Có thể thay bằng bản S3-compatible cùng interface.
 */
@Injectable()
export class FileStorage {
  root() {
    return config.uploadDir;
  }

  tmpDir() {
    return join(this.root(), '.tmp');
  }

  private path(key: string) {
    if (!KEY.test(key)) throw new Error('Invalid storage key');
    return join(this.root(), key);
  }

  async ensureDirs() {
    await mkdir(this.tmpDir(), { recursive: true });
  }

  /** Chuyển tệp tạm (cùng ổ đĩa) vào vị trí lưu. */
  async putFromTemp(key: string, tmpPath: string) {
    const dest = this.path(key);
    await mkdir(join(dest, '..'), { recursive: true });
    await rename(tmpPath, dest);
  }

  stream(key: string) {
    return createReadStream(this.path(key));
  }

  async exists(key: string) {
    return stat(this.path(key)).then(() => true, () => false);
  }

  async delete(keys: string[]) {
    await Promise.all(keys.map((k) => unlink(this.path(k)).catch((e) => { if (e.code !== 'ENOENT') throw e; })));
  }

  /** Liệt kê mọi tệp đã lưu (cho bộ quét tệp mồ côi). */
  async *list(): AsyncGenerator<{ key: string; mtime: Date }> {
    const dirs = await readdir(this.root(), { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory() || d.name === '.tmp') continue;
      for (const f of await readdir(join(this.root(), d.name)).catch(() => [])) {
        const key = `${d.name}/${f}`;
        if (!KEY.test(key)) continue;
        const s = await stat(join(this.root(), key)).catch(() => null);
        if (s?.isFile()) yield { key, mtime: s.mtime };
      }
    }
  }

  async cleanTmp(olderThanMs: number) {
    for (const f of await readdir(this.tmpDir()).catch(() => [])) {
      const p = join(this.tmpDir(), f);
      const s = await stat(p).catch(() => null);
      if (s && Date.now() - s.mtimeMs > olderThanMs) await rm(p, { force: true });
    }
  }
}
