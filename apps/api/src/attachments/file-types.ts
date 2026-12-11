import { open } from 'fs/promises';

/**
 * Loại tệp cho phép: đuôi tệp phải nằm trong danh sách trắng VÀ nội dung (magic bytes) phải khớp.
 * MIME lưu DB do server suy ra — không tin Content-Type của client. Không hỗ trợ svg/html (có thể chứa script).
 */
const OOXML = (mime: string) => ({ mime, check: (b: Buffer) => isZip(b) });
const isZip = (b: Buffer) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));
const startsWith = (b: Buffer, s: string | number[]) => {
  const sig = typeof s === 'string' ? Buffer.from(s, 'latin1') : Buffer.from(s);
  return b.length >= sig.length && b.subarray(0, sig.length).equals(sig);
};

function isText(b: Buffer) {
  if (b.includes(0)) return false;
  try {
    // stream:true → không báo lỗi nếu mẫu cắt giữa một ký tự UTF-8 nhiều byte.
    new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: true });
    return true;
  } catch {
    return false;
  }
}

export const FILE_TYPES: Record<string, { mime: string; check: (b: Buffer) => boolean }> = {
  png: { mime: 'image/png', check: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { mime: 'image/jpeg', check: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { mime: 'image/jpeg', check: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  gif: { mime: 'image/gif', check: (b) => startsWith(b, 'GIF87a') || startsWith(b, 'GIF89a') },
  webp: { mime: 'image/webp', check: (b) => startsWith(b, 'RIFF') && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  pdf: { mime: 'application/pdf', check: (b) => startsWith(b, '%PDF-') },
  zip: { mime: 'application/zip', check: isZip },
  docx: OOXML('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  xlsx: OOXML('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
  pptx: OOXML('application/vnd.openxmlformats-officedocument.presentationml.presentation'),
  txt: { mime: 'text/plain; charset=utf-8', check: isText },
  md: { mime: 'text/markdown; charset=utf-8', check: isText },
  csv: { mime: 'text/csv; charset=utf-8', check: isText },
};

/** Loại được xem trước trên trình duyệt (ảnh, PDF). */
export const PREVIEWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

export const extensionOf = (name: string) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

/** Làm sạch tên tệp gốc (chỉ để hiển thị/tải về): bỏ đường dẫn, ký tự điều khiển; tối đa 200 ký tự. */
export function sanitizeFilename(raw: string) {
  let name = (raw.split(/[\\/]/).pop() ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim();
  if (name.length > 200) {
    const ext = extensionOf(name);
    name = `${name.slice(0, 190 - ext.length)}….${ext}`;
  }
  return name || 'file';
}

export async function readHead(path: string, bytes = 4096) {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Trả về MIME nếu tệp hợp lệ, ngược lại null. */
export async function detectType(path: string, filename: string, allowed: string[]): Promise<string | null> {
  const ext = extensionOf(filename);
  const t = FILE_TYPES[ext];
  if (!t || !allowed.includes(ext)) return null;
  return t.check(await readHead(path)) ? t.mime : null;
}
