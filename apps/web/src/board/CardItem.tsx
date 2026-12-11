import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { Avatar } from '../components/ui';
import { fmtDate } from '../i18n';
import type { CardSummary, Priority } from '../lib/types';

export const PRIORITY_STYLE: Record<Priority, string> = {
  LOW: 'bg-slate-100 text-slate-600',
  MEDIUM: 'bg-sky-100 text-sky-700',
  HIGH: 'bg-orange-100 text-orange-700',
  URGENT: 'bg-red-100 text-red-700',
};

export const isOverdue = (d: string | null) => !!d && new Date(d) < new Date(new Date().toDateString());

export function CardFace({ card, dragging }: { card: CardSummary; dragging?: boolean }) {
  const { t } = useTranslation();
  const overdue = isOverdue(card.dueDate);
  return (
    <div className={`rounded-md border bg-white p-2.5 text-sm shadow-sm ${dragging ? 'rotate-2 border-indigo-300 shadow-lg' : 'border-slate-200 hover:border-slate-300'}`}>
      <p className="break-words font-medium text-slate-800">{card.title}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={`rounded px-1.5 py-0.5 font-medium ${PRIORITY_STYLE[card.priority]}`}>{t(`priority.${card.priority}`)}</span>
        {card.dueDate && (
          <span className={`rounded px-1.5 py-0.5 ${overdue ? 'bg-red-50 font-medium text-red-700' : 'bg-slate-100 text-slate-600'}`} title={overdue ? t('cards.overdue') : t('cards.dueDate')}>
            📅 {fmtDate(card.dueDate, { day: '2-digit', month: '2-digit' })}
          </span>
        )}
        {card._count.comments > 0 && <span className="text-slate-500">💬 {card._count.comments}</span>}
        {card._count.attachments > 0 && <span className="text-slate-500" data-testid="attachment-count">📎 {card._count.attachments}</span>}
        {card.assignee && <span className="ml-auto"><Avatar name={card.assignee.name} size="sm" /></span>}
      </div>
    </div>
  );
}

export function SortableCard({ card, disabled, onOpen }: { card: CardSummary; disabled: boolean; onOpen: () => void }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: `card:${card.id}`,
    data: { type: 'card' },
    disabled,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`list-none ${isDragging ? 'opacity-40' : ''}`}
      {...attributes}
      // Thẻ vẫn mở được khi không kéo được (Viewer) → không đánh dấu aria-disabled.
      aria-disabled={undefined}
      role="button"
      tabIndex={0}
      {...listeners}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
        else listeners?.onKeyDown?.(e);
      }}
      data-testid="card"
      aria-label={card.title}
    >
      <CardFace card={card} />
    </li>
  );
}
