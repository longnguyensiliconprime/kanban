import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { detectType, extensionOf, sanitizeFilename } from './file-types';

const dir = mkdtempSync(join(tmpdir(), 'tf-ft-'));
const file = (name: string, content: Buffer | string) => {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
};
const ALL = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'docx', 'xlsx', 'pptx', 'zip'];

describe('detectType', () => {
  it('accepts content that matches the extension', async () => {
    expect(await detectType(file('a', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'x.PNG', ALL)).toBe('image/png');
    expect(await detectType(file('b', '%PDF-1.7'), 'x.pdf', ALL)).toBe('application/pdf');
    expect(await detectType(file('c', Buffer.from('PK\x03\x04....', 'latin1')), 'x.docx', ALL)).toMatch(/wordprocessingml/);
    expect(await detectType(file('d', 'xin chào, thế giới'), 'x.md', ALL)).toBe('text/markdown; charset=utf-8');
    expect(await detectType(file('e', ''), 'empty.txt', ALL)).toBe('text/plain; charset=utf-8');
  });

  it('rejects mismatched, unknown or disallowed types', async () => {
    expect(await detectType(file('f', '<html></html>'), 'x.png', ALL)).toBeNull();
    expect(await detectType(file('g', '%PDF-1.7'), 'x.png', ALL)).toBeNull();
    expect(await detectType(file('h', '<svg/>'), 'x.svg', ALL)).toBeNull();
    expect(await detectType(file('i', '<html></html>'), 'x.html', ALL)).toBeNull();
    expect(await detectType(file('j', Buffer.from([0xff, 0xfe, 0x00, 0x41])), 'x.txt', ALL)).toBeNull();
    expect(await detectType(file('k', '%PDF-1.7'), 'x.pdf', ['png'])).toBeNull();
    expect(await detectType(file('l', 'abc'), 'noext', ALL)).toBeNull();
  });
});

describe('sanitizeFilename', () => {
  it('strips paths, control and bidi characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\a\\report.pdf')).toBe('report.pdf');
    expect(sanitizeFilename('in\u0000voice\u202Egpj.exe')).toBe('invoicegpj.exe');
    expect(sanitizeFilename('   ')).toBe('file');
    const long = sanitizeFilename(`${'a'.repeat(300)}.pdf`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(extensionOf(long)).toBe('pdf');
  });
});
