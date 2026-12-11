import DOMPurify from 'dompurify';
import { useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Hiển thị Markdown do người dùng nhập một cách an toàn:
 * - react-markdown không bao giờ render HTML thô (skipHtml) → không có dangerouslySetInnerHTML.
 * - URL của link/ảnh được lọc qua defaultUrlTransform (chặn javascript:, data:…) và kiểm tra
 *   thêm bằng DOMPurify như một lớp phòng thủ thứ hai.
 * - Link mở tab mới với rel="noopener noreferrer"; ảnh từ nguồn ngoài bị bỏ để tránh tracking pixel.
 */
const safeUrl = (url: string, key: string) => {
  const u = defaultUrlTransform(url);
  if (!u) return '';
  return DOMPurify.isValidAttribute('a', key, u) ? u : '';
};

export function SafeMarkdown({ children }: { children: string }) {
  return (
    <div className="prose-sm break-words text-sm text-slate-800">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        urlTransform={safeUrl}
        disallowedElements={['img']}
        unwrapDisallowed
        components={{
          a: ({ href, children }) => (href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <span>{children}</span>),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

/** Ô soạn Markdown có tab Xem trước. */
export function MarkdownEditor({ value, onChange, placeholder, rows = 6, labels, id }: {
  value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; id?: string;
  labels: { write: string; preview: string; hint: string; empty: string };
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  return (
    <div>
      <div className="mb-1 flex gap-1 text-xs">
        {(['write', 'preview'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`rounded px-2 py-0.5 ${tab === k ? 'bg-slate-200 font-medium' : 'text-slate-500 hover:bg-slate-100'}`}>
            {labels[k]}
          </button>
        ))}
        <span className="ml-auto text-slate-400">{labels.hint}</span>
      </div>
      {tab === 'write' ? (
        <textarea id={id} className="input font-mono text-[13px]" rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <div className="min-h-24 rounded-md border border-slate-200 px-3 py-2">{value.trim() ? <SafeMarkdown>{value}</SafeMarkdown> : <span className="text-sm text-slate-400">{labels.empty}</span>}</div>
      )}
    </div>
  );
}
