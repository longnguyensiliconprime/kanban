import { BadRequestException } from '@nestjs/common';
import dns from 'dns';
import { BlockList, isIP, LookupFunction } from 'net';
import { config } from '../common/config';

/**
 * Chống SSRF cho webhook: chặn địa chỉ không định tuyến công khai (loopback, private, link-local —
 * gồm metadata cloud 169.254.169.254 —, CGNAT, multicast, dành riêng, IPv6 ULA/link-local, IPv4-mapped…).
 * Kiểm tra cả lúc tạo webhook lẫn lúc kết nối (lookup tùy chỉnh) → chống DNS rebinding.
 */
// Hai danh sách riêng: BlockList của Node áp luật IPv6 (vd. ::ffff:0:0/96) lên cả địa chỉ IPv4 khi dùng chung,
// khiến MỌI IPv4 công khai bị chặn.
const blocked4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked4.addSubnet(net, prefix, 'ipv4');
const blocked6 = new BlockList();
for (const [net, prefix] of [
  // ::ffff:0:0/96 (IPv4-mapped), 64:ff9b::/96 (NAT64), 2002::/16 (6to4) đều có thể trỏ về IPv4 nội bộ → chặn cả dải.
  // ::/96 gồm IPv4-compatible cũ (::7f00:1) cùng :: và ::1; ::ffff:0:0:0/96 là SIIT (::ffff:0:a.b.c.d).
  ['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked6.addSubnet(net, prefix, 'ipv6');

export function isBlockedIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked4.check(ip, 'ipv4');
  if (v === 6) return blocked6.check(ip, 'ipv6');
  return true;
}

const stripBrackets = (h: string) => (h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h);

/** Kiểm tra cú pháp + địa chỉ đích của URL webhook (khi tạo/sửa). */
export async function assertSafeWebhookUrl(raw: string): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BadRequestException('URL không hợp lệ');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new BadRequestException('Chỉ hỗ trợ http và https');
  if (u.username || u.password) throw new BadRequestException('URL không được chứa thông tin đăng nhập');
  if (config.webhookAllowPrivate) return u.toString();
  const host = stripBrackets(u.hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) throw new BadRequestException('Không cho phép gửi tới địa chỉ nội bộ');
  const addrs = isIP(host) ? [host] : await dns.promises.lookup(host, { all: true }).then((a) => a.map((x) => x.address)).catch(() => {
    throw new BadRequestException('Không phân giải được tên miền');
  });
  if (addrs.some(isBlockedIp)) throw new BadRequestException('Không cho phép gửi tới địa chỉ nội bộ');
  return u.toString();
}

/** Kiểm tra lại ngay trước khi kết nối (IP literal không đi qua lookup). */
export function assertSafeHostLiteral(hostname: string) {
  const host = stripBrackets(hostname);
  if (config.webhookAllowPrivate) return;
  if (host === 'localhost' || host.endsWith('.localhost')) throw new Error('Địa chỉ nội bộ bị chặn');
  if (isIP(host) && isBlockedIp(host)) throw new Error('Địa chỉ nội bộ bị chặn');
}

/** `lookup` cho http.request: kết nối đúng IP đã kiểm tra (không phân giải lần hai). */
export const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as dns.LookupAddress[];
    if (!config.webhookAllowPrivate && (!list.length || list.some((a) => isBlockedIp(a.address)))) {
      return (callback as (e: Error) => void)(new Error('Địa chỉ nội bộ bị chặn'));
    }
    if (options.all) return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    (callback as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
  });
};
