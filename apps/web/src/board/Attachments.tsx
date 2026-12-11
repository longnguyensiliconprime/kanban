import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorBox, Modal, Spinner, useConfirm } from '../components/ui';
import { fmtBytes, fmtDateTime } from '../i18n';
import { del, downloadFile, fetchBlob, get, uploadFiles } from '../lib/api';
import { qk } from '../lib/queries';
import type { Attachment, CardDetail, StorageUsage } from '../lib/types';

const isImage = (m: string) => /^image\/(png|jpeg|gif|webp)$/.test(m);
const extOf = (n: string) => (n.includes('.') ? n.slice(n.lastIndexOf('.') + 1).toLowerCase() : '');

/** Blob URL của tệp (tải kèm header Authorization). MIME chỉ dùng loại server đã kiểm tra. */
function useBlobUrl(a: Attachment | null, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const id = a?.id;
  const mime = a?.mimeType;
  const previewable = !!a?.previewable;
  useEffect(() => {
    if (!id || !mime || !enabled || !previewable) return;
    let revoked = false;
    let u: string | null = null;
    fetchBlob(`/attachments/${id}/download?inline=1`, mime)
      .then((b) => { if (!revoked) { u = URL.createObjectURL(b); setUrl(u); } })
      .catch(setError);
    return () => { revoked = true; if (u) URL.revokeObjectURL(u); setUrl(null); };
  }, [id, mime, previewable, enabled]);
  return { url, error };
}

function Thumb({ a }: { a: Attachment }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !isImage(a.mimeType)) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); io.disconnect(); } });
    io.observe(el);
    return () => io.disconnect();
  }, [a.mimeType]);
  const { url } = useBlobUrl(a, visible && isImage(a.mimeType));
  return (
    <span ref={ref} className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-slate-100 text-[10px] font-semibold uppercase text-slate-500">
      {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : extOf(a.filename) || '?'}
    </span>
  );
}

function Preview({ a, onClose }: { a: Attachment; onClose: () => void }) {
  const { t } = useTranslation();
  const { url, error } = useBlobUrl(a, true);
  return (
    <Modal open onClose={onClose} wide title={<span className="break-all">{a.filename}</span>}>
      <ErrorBox error={error} />
      {!url ? <div className="flex justify-center py-10"><Spinner /></div> : isImage(a.mimeType) ? (
        <img src={url} alt={a.filename} className="mx-auto max-h-[70vh] max-w-full object-contain" data-testid="preview-image" />
      ) : (
        <iframe src={url} title={a.filename} className="h-[70vh] w-full rounded border border-slate-200" data-testid="preview-pdf" />
      )}
      <div className="mt-3 flex justify-end">
        <button className="btn-secondary text-sm" onClick={() => downloadFile(`/attachments/${a.id}/download`, a.filename)}>{t('attachments.download')}</button>
      </div>
    </Modal>
  );
}

export function Attachments({ card, workspaceId, onChange }: { card: CardDetail; workspaceId: string; onChange: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const limits = useQuery({ queryKey: qk.storage(workspaceId), queryFn: () => get<StorageUsage>(`/workspaces/${workspaceId}/storage`), staleTime: 60_000 });
  const done = () => { onChange(); qc.invalidateQueries({ queryKey: qk.storage(workspaceId) }); };
  const upload = useMutation({ mutationFn: (files: File[]) => uploadFiles<Attachment[]>(`/cards/${card.id}/attachments`, files), onSuccess: done });
  const remove = useMutation({ mutationFn: (id: string) => del(`/attachments/${id}`), onSuccess: done });
  const download = useMutation({ mutationFn: (a: Attachment) => downloadFile(`/attachments/${a.id}/download`, a.filename) });

  /** Kiểm tra sơ bộ ở client (server vẫn kiểm tra lại đầy đủ). */
  const start = (list: FileList | null) => {
    setLocalError(null);
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const l = limits.data;
    if (l) {
      if (files.length > l.maxFiles) return setLocalError(t('attachments.tooMany', { n: l.maxFiles }));
      const big = files.find((f) => f.size > l.maxFileBytes);
      if (big) return setLocalError(t('attachments.tooBig', { name: big.name, size: fmtBytes(l.maxFileBytes) }));
      const bad = files.find((f) => !l.allowedExtensions.includes(extOf(f.name)));
      if (bad) return setLocalError(t('attachments.badType', { name: bad.name }));
    }
    upload.mutate(files);
  };

  const canUpload = card.permissions.canUpload;
  return (
    <section data-testid="attachments">
      <h3 className="mb-2 text-sm font-semibold text-slate-700">{t('attachments.title')} ({card.attachments.length})</h3>
      {canUpload && (
        <div
          className={`mb-3 rounded-md border-2 border-dashed px-3 py-4 text-center text-sm ${over ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 text-slate-500'}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); start(e.dataTransfer.files); }}
          data-testid="dropzone"
        >
          {upload.isPending ? <span className="inline-flex items-center gap-2"><Spinner />{t('attachments.uploading')}</span> : (
            <>
              {t('attachments.drop')}{' '}
              <button type="button" className="font-medium text-indigo-600 hover:underline" onClick={() => inputRef.current?.click()}>{t('attachments.choose')}</button>
              <input ref={inputRef} type="file" multiple className="hidden" data-testid="file-input"
                accept={limits.data?.allowedExtensions.map((e) => `.${e}`).join(',')}
                onChange={(e) => { start(e.target.files); e.target.value = ''; }} />
              {limits.data && <div className="mt-1 text-xs text-slate-400">{t('attachments.limits', { size: fmtBytes(limits.data.maxFileBytes), types: limits.data.allowedExtensions.join(', ') })}</div>}
            </>
          )}
        </div>
      )}
      {localError && <div role="alert" className="mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{localError}</div>}
      <ErrorBox error={upload.error ?? remove.error ?? download.error} />
      {!card.attachments.length ? <p className="text-sm text-slate-400">{t('attachments.none')}</p> : (
        <ul className="space-y-2">
          {card.attachments.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded-md border border-slate-100 p-2 text-sm" data-testid="attachment">
              <Thumb a={a} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={a.filename}>{a.filename}</div>
                <div className="text-xs text-slate-500">{fmtBytes(a.size)} · {t('attachments.by', { name: a.uploader?.name ?? '?', date: fmtDateTime(a.createdAt) })}</div>
              </div>
              {a.previewable && <button className="btn-ghost px-2 text-xs" onClick={() => setPreview(a)}>{t('attachments.preview')}</button>}
              <button className="btn-ghost px-2 text-xs" onClick={() => download.mutate(a)}>{t('attachments.download')}</button>
              {a.canDelete && (
                <button className="btn-ghost px-2 text-xs text-red-600" aria-label={`${t('common.delete')} ${a.filename}`}
                  onClick={async () => { if (await confirm(t('attachments.deleteConfirm', { name: a.filename }))) remove.mutate(a.id); }}>✕</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview && <Preview a={preview} onClose={() => setPreview(null)} />}
      {dialog}
    </section>
  );
}
