import {
  closestCenter, CollisionDetection, DndContext, DragEndEvent, DragOverEvent, DragOverlay, DragStartEvent, KeyboardSensor,
  PointerSensor, pointerWithin, rectIntersection, TouchSensor, UniqueIdentifier, useSensor, useSensors,
} from '@dnd-kit/core';
import { arrayMove, horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useToast } from '../components/toast';
import { Avatar, ErrorBox, PageLoader } from '../components/ui';
import { post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qk, useBoard } from '../lib/queries';
import { ConnState, PresenceUser, useBoardRealtime } from '../lib/realtime';
import type { Column } from '../lib/types';
import { ArchivedCardsModal } from './ArchivedCardsModal';
import { BoardColumn } from './BoardColumn';
import { BoardSettingsModal } from './BoardSettingsModal';
import { CardFace } from './CardItem';
import { CardModal } from './CardModal';

const isCol = (id: UniqueIdentifier) => String(id).startsWith('col:');
const cardKey = (id: string) => `card:${id}`;

export function BoardPage() {
  const { boardId = '' } = useParams();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useBoard(boardId);
  const [params, setParams] = useSearchParams();
  const openCardId = params.get('card');
  const openCard = (id: string | null) => setParams(id ? { card: id } : {}, { replace: !id });

  // Bản sao cục bộ để kéo thả mượt (optimistic); đồng bộ lại từ server khi không kéo.
  const [cols, setCols] = useState<Column[]>([]);
  const colsRef = useRef(cols);
  colsRef.current = cols;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [newCol, setNewCol] = useState('');

  useEffect(() => { if (q.data && !activeId) setCols(q.data.columns); }, [q.data, activeId]);

  const toast = useToast();
  const nav = useNavigate();
  const { user: me } = useAuth();
  const { presence, state } = useBoardRealtime(boardId, me?.id, {
    onAccessLost: (deleted) => {
      toast({ tone: 'warning', title: t(deleted ? 'realtime.boardDeleted' : 'realtime.accessLost') });
      nav(q.data ? `/w/${q.data.workspaceId}` : '/');
    },
  });

  const refresh = () => qc.invalidateQueries({ queryKey: qk.board(boardId) });
  const onError = (e: unknown) => { setError(e); refresh(); };
  const moveCard = useMutation({
    mutationFn: (v: { cardId: string; columnId: string; index: number; baseVersion?: number }) =>
      post<{ overwrote?: { field: string; user: { name: string } }[] }>(`/cards/${v.cardId}/move`, { columnId: v.columnId, index: v.index, baseVersion: v.baseVersion }),
    onSuccess: (r) => {
      setError(null);
      if (r?.overwrote?.length) {
        toast({ title: t('realtime.youOverwrote', { names: [...new Set(r.overwrote.map((o) => o.user.name))].join(', '), fields: t('realtime.fields.position') }) });
      }
    },
    onError, onSettled: refresh,
  });
  const reorder = useMutation({
    mutationFn: (columnIds: string[]) => post(`/boards/${boardId}/columns/reorder`, { columnIds }),
    onSuccess: () => setError(null), onError, onSettled: refresh,
  });
  const addColumn = useMutation({
    mutationFn: () => post(`/boards/${boardId}/columns`, { name: newCol }),
    onSuccess: () => { setNewCol(''); refresh(); }, onError,
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] } }),
  );

  /** Kéo cột: chỉ so với cột. Kéo thẻ: tìm cột dưới con trỏ rồi thẻ gần nhất trong cột đó. */
  const collision: CollisionDetection = useCallback((args) => {
    if (isCol(args.active.id)) {
      return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => isCol(c.id)) });
    }
    const pointer = pointerWithin(args);
    const hits = pointer.length ? pointer : rectIntersection(args);
    const colHit = hits.find((h) => isCol(h.id));
    if (colHit) {
      const col = colsRef.current.find((c) => `col:${c.id}` === colHit.id);
      if (col?.cards.length) {
        const ids = new Set(col.cards.map((c) => cardKey(c.id)));
        const inner = closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => ids.has(String(c.id))) });
        if (inner.length) return inner;
      }
      return [colHit];
    }
    return hits;
  }, []);

  const colOfCard = (list: Column[], key: string) => list.find((c) => c.cards.some((k) => cardKey(k.id) === key));

  const onDragStart = (e: DragStartEvent) => { setActiveId(String(e.active.id)); setError(null); };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    const a = String(active.id);
    if (isCol(a) || !over) return;
    const o = String(over.id);
    setCols((prev) => {
      const from = colOfCard(prev, a);
      const to = isCol(o) ? prev.find((c) => `col:${c.id}` === o) : colOfCard(prev, o);
      if (!from || !to || from.id === to.id) return prev;
      const card = from.cards.find((k) => cardKey(k.id) === a)!;
      let idx = to.cards.length;
      if (!isCol(o)) {
        const overIdx = to.cards.findIndex((k) => cardKey(k.id) === o);
        const r = active.rect.current.translated;
        const below = r && r.top > over.rect.top + over.rect.height / 2;
        idx = overIdx + (below ? 1 : 0);
      }
      return prev.map((c) =>
        c.id === from.id ? { ...c, cards: c.cards.filter((k) => k.id !== card.id) }
        : c.id === to.id ? { ...c, cards: [...c.cards.slice(0, idx), { ...card, columnId: to.id }, ...c.cards.slice(idx)] }
        : c);
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    const a = String(active.id);
    const server = q.data!.columns;
    if (!over) { setCols(server); return; }
    const o = String(over.id);
    if (isCol(a)) {
      const from = cols.findIndex((c) => `col:${c.id}` === a);
      const to = cols.findIndex((c) => `col:${c.id}` === o);
      if (from < 0 || to < 0 || from === to) return;
      const next = arrayMove(cols, from, to);
      setCols(next);
      reorder.mutate(next.map((c) => c.id));
      return;
    }
    const col = colOfCard(colsRef.current, a);
    if (!col) return;
    let cards = col.cards;
    const ai = cards.findIndex((k) => cardKey(k.id) === a);
    const oi = cards.findIndex((k) => cardKey(k.id) === o);
    if (oi >= 0 && ai !== oi) cards = arrayMove(cards, ai, oi);
    const next = colsRef.current.map((c) => (c.id === col.id ? { ...c, cards } : c));
    setCols(next);
    const cardId = a.slice(5);
    const index = cards.findIndex((k) => k.id === cardId);
    const origCol = colOfCard(server, a)!;
    const origIdx = origCol.cards.findIndex((k) => k.id === cardId);
    const baseVersion = origCol.cards[origIdx]?.version;
    if (origCol.id !== col.id || origIdx !== index) moveCard.mutate({ cardId, columnId: col.id, index, baseVersion });
  };

  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <div className="mx-auto max-w-4xl p-4"><ErrorBox error={q.error} /></div>;
  const board = q.data;
  const { canEdit, canManage, role } = board.permissions;
  const activeCard = activeId && !isCol(activeId) ? cols.flatMap((c) => c.cards).find((k) => cardKey(k.id) === activeId) : null;
  const activeCol = activeId && isCol(activeId) ? cols.find((c) => `col:${c.id}` === activeId) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:px-5">
        <Link to={`/w/${board.workspaceId}`} className="btn-ghost px-2 text-sm" aria-label={t('common.back')}>←</Link>
        <h1 className="min-w-0 truncate text-lg font-semibold">{board.name}</h1>
        <span className="text-xs text-slate-500">{board.visibility === 'PRIVATE' ? `🔒 ${t('boards.PRIVATE')}` : `👥 ${t('boards.WORKSPACE')}`}</span>
        <div className="ml-auto flex items-center gap-2">
          <Presence users={presence} state={state} />
        </div>
        <div className="flex gap-1">
          <button className="btn-ghost text-sm" onClick={() => setArchivedOpen(true)}>🗄 <span className="hidden sm:inline">{t('boards.archivedCards')}</span></button>
          {canManage && <button className="btn-ghost text-sm" onClick={() => setSettingsOpen(true)}>⚙ <span className="hidden sm:inline">{t('boards.settings')}</span></button>}
        </div>
      </div>
      {board.archivedAt ? (
        <div className="bg-amber-50 px-5 py-1.5 text-sm text-amber-800">{t('boards.archivedBanner')}</div>
      ) : role === 'VIEWER' ? (
        <div className="bg-slate-100 px-5 py-1.5 text-sm text-slate-600">{t('boards.readOnlyBanner')}</div>
      ) : null}
      {error ? <div className="px-5 pt-2"><ErrorBox error={error} /></div> : null}

      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd}
        onDragCancel={() => { setActiveId(null); setCols(board.columns); }}>
        <div className="flex min-h-0 flex-1 items-start gap-3 overflow-x-auto p-3 sm:p-5">
          <SortableContext items={cols.map((c) => `col:${c.id}`)} strategy={horizontalListSortingStrategy}>
            {cols.map((c) => (
              <BoardColumn key={c.id} column={c} boardId={board.id} canEdit={canEdit} onOpenCard={openCard} onError={setError} />
            ))}
          </SortableContext>
          {canEdit && (
            <form className="w-64 shrink-0 rounded-lg bg-slate-100/70 p-2" onSubmit={(e) => { e.preventDefault(); if (newCol.trim()) addColumn.mutate(); }}>
              <input className="input text-sm" placeholder={`+ ${t('columns.add')}`} value={newCol} maxLength={60} onChange={(e) => setNewCol(e.target.value)} aria-label={t('columns.name')} />
              {newCol.trim() && <button className="btn-primary mt-2 text-xs" disabled={addColumn.isPending}>{t('columns.add')}</button>}
            </form>
          )}
        </div>
        <DragOverlay>
          {activeCard ? <div className="w-64"><CardFace card={activeCard} dragging /></div> : null}
          {activeCol ? <div className="w-72 rounded-lg bg-slate-200/90 p-3 text-sm font-semibold shadow-lg">{activeCol.name}</div> : null}
        </DragOverlay>
      </DndContext>

      {openCardId && <CardModal cardId={openCardId} board={board} onClose={() => openCard(null)} />}
      <BoardSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} board={board} />
      <ArchivedCardsModal open={archivedOpen} onClose={() => setArchivedOpen(false)} boardId={board.id} onOpen={(id) => { setArchivedOpen(false); openCard(id); }} />
    </div>
  );
}

const STATE_DOT: Record<ConnState, string> = {
  online: 'bg-emerald-500', connecting: 'bg-slate-400', reconnecting: 'bg-amber-500 animate-pulse', offline: 'bg-red-500',
};

/** Ai đang xem board + trạng thái kết nối real-time. */
function Presence({ users, state }: { users: PresenceUser[]; state: ConnState }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const others = users.filter((u) => u.id !== user?.id);
  return (
    <div className="flex items-center gap-2" data-testid="presence">
      {others.length > 0 && (
        <div className="flex items-center -space-x-1.5" title={`${t('realtime.viewing')}: ${others.map((u) => u.name).join(', ')}`}>
          {others.slice(0, 5).map((u) => <span key={u.id} className="rounded-full ring-2 ring-white" data-testid="presence-user"><Avatar name={u.name} size="sm" /></span>)}
          {others.length > 5 && <span className="pl-2 text-xs text-slate-500">+{others.length - 5}</span>}
        </div>
      )}
      <span className="flex items-center gap-1.5 text-xs text-slate-500" role="status" data-state={state}>
        <span className={`h-2 w-2 rounded-full ${STATE_DOT[state]}`} />
        <span className={state === 'online' ? 'hidden lg:inline' : ''}>{t(`realtime.${state === 'online' ? 'online' : state}`)}</span>
      </span>
    </div>
  );
}
