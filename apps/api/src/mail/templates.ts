/** Mẫu email song ngữ. Chỉ chèn URL dựng từ WEB_ORIGIN cấu hình (không dùng Host header). */
type Locale = 'vi' | 'en';
export interface Mail { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(lines: string[], action?: { url: string; label: string }) {
  const body = lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join('');
  const button = action
    ? `<p style="margin:20px 0"><a href="${esc(action.url)}" style="background:#4f46e5;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${esc(action.label)}</a></p>
       <p style="font-size:12px;color:#64748b;word-break:break-all">${esc(action.url)}</p>`
    : '';
  return `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#0f172a;max-width:520px">
    <p style="font-weight:600;color:#4338ca;font-size:18px">TaskFlow</p>${body}${button}</div>`;
}

function build(lines: string[], subject: string, action?: { url: string; label: string }): Mail {
  const text = [...lines, ...(action ? ['', `${action.label}: ${action.url}`] : [])].join('\n');
  return { subject, text, html: layout(lines, action) };
}

const fmt = (d: Date, l: Locale) =>
  d.toLocaleString(l === 'vi' ? 'vi-VN' : 'en-US', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

export const templates = {
  verifyEmail(l: Locale, name: string, url: string, hours: number): Mail {
    return l === 'vi'
      ? build([`Chào ${name},`, 'Hãy xác thực địa chỉ email để dùng đầy đủ TaskFlow.', `Link có hiệu lực trong ${hours} giờ và chỉ dùng được một lần.`],
        'Xác thực email TaskFlow', { url, label: 'Xác thực email' })
      : build([`Hi ${name},`, 'Please verify your email address to unlock all of TaskFlow.', `The link is valid for ${hours} hours and can be used once.`],
        'Verify your TaskFlow email', { url, label: 'Verify email' });
  },

  resetPassword(l: Locale, name: string, url: string, minutes: number): Mail {
    return l === 'vi'
      ? build([`Chào ${name},`, 'Có yêu cầu đặt lại mật khẩu cho tài khoản TaskFlow của bạn.',
        `Link có hiệu lực trong ${minutes} phút và chỉ dùng được một lần. Đặt lại mật khẩu sẽ đăng xuất mọi thiết bị.`,
        'Nếu không phải bạn yêu cầu, hãy bỏ qua email này.'], 'Đặt lại mật khẩu TaskFlow', { url, label: 'Đặt lại mật khẩu' })
      : build([`Hi ${name},`, 'Someone requested a password reset for your TaskFlow account.',
        `The link is valid for ${minutes} minutes and can be used once. Resetting signs you out everywhere.`,
        "If you didn't request this, you can ignore this email."], 'Reset your TaskFlow password', { url, label: 'Reset password' });
  },

  accountLocked(l: Locale, name: string, until: Date, resetUrl: string, attempts: number): Mail {
    return l === 'vi'
      ? build([`Chào ${name},`, `Tài khoản của bạn tạm bị khóa đăng nhập sau ${attempts} lần nhập sai mật khẩu.`,
        `Khóa sẽ tự mở lúc ${fmt(until, l)}.`, 'Nếu không phải bạn, hãy đặt lại mật khẩu ngay (việc này cũng mở khóa).'],
        'Tài khoản TaskFlow tạm bị khóa', { url: resetUrl, label: 'Đặt lại mật khẩu' })
      : build([`Hi ${name},`, `Sign-in to your account was temporarily locked after ${attempts} failed password attempts.`,
        `It unlocks automatically at ${fmt(until, l)}.`, "If this wasn't you, reset your password now (this also unlocks the account)."],
        'Your TaskFlow account is temporarily locked', { url: resetUrl, label: 'Reset password' });
  },
};
