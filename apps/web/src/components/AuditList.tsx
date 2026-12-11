import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { fmtBytes, fmtDateTime } from '../i18n';
import type { AuditEntry } from '../lib/types';

/** Diễn giải metadata thành các dòng ngắn gọn "khóa: từ → đến". */
function describe(meta: AuditEntry['metadata'], t: TFunction, users: Record<string, string>): string[] {
  if (!meta) return [];
  const fmt = (v: unknown): string => {
    if (v === null || v === undefined || v === '') return '∅';
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDateTime(v);
    if (typeof v === 'string' && ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'].includes(v)) return t(`roles.${v}`);
    if (typeof v === 'string' && ['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(v)) return t(`priority.${v}`);
    if (typeof v === 'string' && ['PRIVATE', 'WORKSPACE'].includes(v)) return t(`boards.${v}`);
    if (typeof v === 'string' && users[v]) return users[v];
    if (Array.isArray(v)) return v.map(fmt).join(', ');
    if (v && typeof v === 'object' && 'field' in v) {
      const o = v as { field: string; userId?: string };
      return `${t(`realtime.fields.${o.field}`, { defaultValue: o.field })}${o.userId ? ` (${users[o.userId] ?? '?'})` : ''}`;
    }
    return String(v);
  };
  const lines: string[] = [];
  const walk = (obj: Record<string, unknown>) => {
    for (const [key, v] of Object.entries(obj)) {
      const k = t(`meta.${key}`, { defaultValue: key });
      if (['boardId', 'cardId', 'inviteId'].includes(key)) continue;
      if (key === 'changes' && v && typeof v === 'object') { walk(v as Record<string, unknown>); continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if ('changed' in o) lines.push(`${k}: ✎`);
        else if ('from' in o || 'to' in o) lines.push(`${k}: ${fmt(o.from)} → ${fmt(o.to)}`);
        else lines.push(`${k}: ${JSON.stringify(o)}`);
      } else lines.push(`${k}: ${key === 'size' && typeof v === 'number' ? fmtBytes(v) : fmt(v)}`);
    }
  };
  // Tiêu đề đã hiển thị ở dòng chính → bỏ khóa title cấp cao nhất (vẫn giữ changes.title).
  const { title: _title, from, to, ...rest } = meta;
  if (from !== undefined && to !== undefined && typeof from !== 'object' && typeof to !== 'object') {
    lines.push(`${fmt(from)} → ${fmt(to)}`);
    walk(rest);
  } else walk({ ...rest, ...(from !== undefined && { from }), ...(to !== undefined && { to }) });
  return lines;
}

export function AuditList({ items, showIp = true, users = {} }: { items: AuditEntry[]; showIp?: boolean; users?: Record<string, string> }) {
  const { t } = useTranslation();
  return (
    <ul className="card divide-y divide-slate-100">
      {items.map((e) => {
        const boardId = (e.metadata?.boardId as string | undefined) ?? (e.entityType === 'board' && e.action !== 'board.deleted' ? e.entityId : null);
        return (
          <li key={e.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[150px_180px_1fr]" data-testid="audit-row">
            <div className="text-xs text-slate-500">
              {fmtDateTime(e.createdAt)}
              {showIp && e.ip && <div className="font-mono text-[11px] text-slate-400">{e.ip}</div>}
            </div>
            <div className="truncate text-xs">
              <span className="font-medium text-slate-700">{e.actorLabel ?? t('audit.system')}</span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${e.category === 'SECURITY' ? 'bg-rose-100 text-rose-700' : 'bg-sky-100 text-sky-700'}`}>{t(`audit.${e.category}`)}</span>
                <span className="font-medium">{t(`actions.${e.action}`, { defaultValue: e.action })}</span>
                {typeof e.metadata?.title === 'string' && <span className="truncate text-slate-600">“{e.metadata.title}”</span>}
                {e.apiTokenId && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600" title={e.apiTokenId}>API token</span>}
                {boardId && <Link to={`/b/${boardId}`} className="text-xs text-indigo-600 hover:underline">↗</Link>}
              </div>
              <ul className="mt-0.5 text-xs text-slate-500">
                {describe(e.metadata, t, users).map((l, i) => <li key={i} className="break-words">{l}</li>)}
              </ul>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
