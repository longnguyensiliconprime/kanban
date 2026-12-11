import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api';
import type { Role } from '../lib/types';

export function Spinner({ className = '' }: { className?: string }) {
  return <span className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`} aria-hidden />;
}

export function PageLoader() {
  const { t } = useTranslation();
  return <div className="flex items-center justify-center gap-2 py-16 text-slate-500"><Spinner /> {t('common.loading')}</div>;
}

export function ErrorBox({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const msg = error instanceof ApiError && error.status === 404 ? t('common.notFound')
    : error instanceof ApiError && error.code === 'EMAIL_NOT_VERIFIED' ? t('recovery.needVerify')
    : error instanceof Error ? error.message : t('common.error');
  return <div role="alert" className="whitespace-pre-line rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{msg}</div>;
}

export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      {children(id)}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

const ROLE_STYLE: Record<Role, string> = {
  OWNER: 'bg-amber-100 text-amber-800',
  ADMIN: 'bg-indigo-100 text-indigo-800',
  MEMBER: 'bg-emerald-100 text-emerald-800',
  VIEWER: 'bg-slate-200 text-slate-700',
};

export function RoleBadge({ role }: { role: Role }) {
  const { t } = useTranslation();
  return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${ROLE_STYLE[role]}`}>{t(`roles.${role}`)}</span>;
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(-2).map((s) => s[0]!.toUpperCase()).join('');
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  const dim = size === 'sm' ? 'h-6 w-6 text-[10px]' : 'h-8 w-8 text-xs';
  return (
    <span title={name} className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${dim}`} style={{ background: `hsl(${h} 55% 45%)` }}>
      {initials || '?'}
    </span>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      // React lan sự kiện close của <dialog> con lên <dialog> cha: chỉ xử lý khi chính dialog này đóng,
      // nếu không, đóng hộp xác nhận/xem trước lồng bên trong sẽ đóng luôn modal bên ngoài.
      onClose={(e) => { if (e.target === ref.current) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className={`m-auto w-[calc(100%-1.5rem)] rounded-xl p-0 shadow-xl backdrop:bg-slate-900/40 ${wide ? 'max-w-3xl' : 'max-w-md'}`}
    >
      {open && (
        <div className="flex max-h-[90vh] flex-col">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-3">
            <h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
            <button className="btn-ghost -mr-2 px-2" onClick={onClose} aria-label="close">✕</button>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}

/** Hộp thoại xác nhận trong trang (không dùng window.confirm). */
export function useConfirm() {
  const { t } = useTranslation();
  const [state, setState] = useState<{ message: ReactNode; danger?: boolean; resolve: (v: boolean) => void } | null>(null);
  const confirm = (message: ReactNode, danger = true) => new Promise<boolean>((resolve) => setState({ message, danger, resolve }));
  const done = (v: boolean) => { state?.resolve(v); setState(null); };
  const dialog = (
    <Modal open={!!state} onClose={() => done(false)} title={t('common.confirm')}>
      <p className="text-sm text-slate-700">{state?.message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-secondary" onClick={() => done(false)}>{t('common.cancel')}</button>
        <button className={state?.danger ? 'btn-danger' : 'btn-primary'} onClick={() => done(true)} autoFocus>{t('common.confirm')}</button>
      </div>
    </Modal>
  );
  return { confirm, dialog };
}

export function LangSwitch() {
  const { i18n } = useTranslation();
  return (
    <div className="inline-flex overflow-hidden rounded-md border border-slate-300 text-xs">
      {(['vi', 'en'] as const).map((l) => (
        <button
          key={l}
          onClick={() => i18n.changeLanguage(l)}
          className={`px-2 py-1 font-medium ${i18n.language === l ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
          aria-pressed={i18n.language === l}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500">{children}</div>;
}
