import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ErrorBox, Field, Modal, useConfirm } from '../components/ui';
import { del, patch, post } from '../lib/api';
import { qk } from '../lib/queries';
import type { Board, Visibility } from '../lib/types';

export function BoardSettingsModal({ open, onClose, board }: { open: boolean; onClose: () => void; board: Board }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { confirm, dialog } = useConfirm();
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description);
  const [visibility, setVisibility] = useState<Visibility>(board.visibility);
  useEffect(() => { if (open) { setName(board.name); setDescription(board.description); setVisibility(board.visibility); } }, [open, board]);
  const done = () => { qc.invalidateQueries({ queryKey: qk.board(board.id) }); qc.invalidateQueries({ queryKey: ['workspace', board.workspaceId, 'boards'] }); };
  const save = useMutation({ mutationFn: () => patch(`/boards/${board.id}`, { name, description, visibility }), onSuccess: () => { done(); onClose(); } });
  const archive = useMutation({ mutationFn: () => post(`/boards/${board.id}/${board.archivedAt ? 'restore' : 'archive'}`), onSuccess: () => { done(); onClose(); } });
  const remove = useMutation({ mutationFn: () => del(`/boards/${board.id}`), onSuccess: () => { done(); nav(`/w/${board.workspaceId}`); } });
  return (
    <Modal open={open} onClose={onClose} title={t('boards.settings')}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t('boards.name')}>{(id) => <input id={id} className="input" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label={t('boards.description')}>{(id) => <textarea id={id} className="input" rows={2} value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <Field label={t('boards.visibility')} hint={t(visibility === 'PRIVATE' ? 'boards.privateHint' : 'boards.workspaceHint')}>{(id) => (
          <select id={id} className="input" value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
            <option value="WORKSPACE">{t('boards.WORKSPACE')}</option>
            <option value="PRIVATE">{t('boards.PRIVATE')}</option>
          </select>
        )}</Field>
        <ErrorBox error={save.error ?? archive.error ?? remove.error} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={!name.trim() || save.isPending}>{t('common.save')}</button>
          <button type="button" className="btn-secondary" onClick={() => archive.mutate()}>{board.archivedAt ? t('common.restore') : t('common.archive')}</button>
          <button type="button" className="btn-ghost ml-auto text-red-600" onClick={async () => { if (await confirm(t('boards.deleteConfirm', { name: board.name }))) remove.mutate(); }}>{t('common.delete')}</button>
        </div>
      </form>
      {dialog}
    </Modal>
  );
}
