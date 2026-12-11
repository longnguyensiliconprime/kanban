import { createContext, ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface ToastInput {
  title: ReactNode;
  body?: ReactNode;
  tone?: 'info' | 'warning' | 'success' | 'error';
  /** ms; 0 = không tự đóng */
  duration?: number;
  action?: { label: string; onClick: () => void };
}
interface Toast extends ToastInput { id: number }

const Ctx = createContext<((t: ToastInput) => void) | null>(null);
let seq = 0;

const TONE: Record<NonNullable<ToastInput['tone']>, string> = {
  info: 'border-indigo-200 bg-white',
  warning: 'border-amber-300 bg-amber-50',
  success: 'border-emerald-200 bg-emerald-50',
  error: 'border-red-200 bg-red-50',
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((l) => l.filter((x) => x.id !== id)), []);
  const push = useCallback((input: ToastInput) => {
    const id = ++seq;
    setToasts((l) => [...l.slice(-4), { ...input, id }]);
    const d = input.duration ?? 8000;
    if (d) setTimeout(() => dismiss(id), d);
  }, [dismiss]);
  const value = useMemo(() => push, [push]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-3 right-3 z-50 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} role="status" className={`pointer-events-auto rounded-lg border p-3 text-sm shadow-lg ${TONE[x.tone ?? 'info']}`}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-800">{x.title}</div>
                {x.body && <div className="mt-1 break-words text-slate-600">{x.body}</div>}
                {x.action && (
                  <button className="mt-2 text-xs font-medium text-indigo-700 hover:underline" onClick={() => { x.action!.onClick(); dismiss(x.id); }}>
                    {x.action.label}
                  </button>
                )}
              </div>
              <button className="text-slate-400 hover:text-slate-700" aria-label={t('common.close')} onClick={() => dismiss(x.id)}>✕</button>
            </div>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useToast outside ToastProvider');
  return c;
}
