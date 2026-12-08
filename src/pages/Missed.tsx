import { useEffect, useState } from 'react';
import { api } from '../api.js';
import type { MissedPreview, MissedRow } from '../api.js';
import {
  Button, Card, Empty, Icon, rowCls, ErrorText, fmtDateTime, Loading, Notice, PageTitle, useAction, useApp, useLoad,
} from '../components/ui.js';
import { t } from '../i18n/he.js';
import type { MessageKey } from '../i18n/he.js';

export default function Missed() {
  const { settings, refreshSummary } = useApp();
  const list = useLoad(() => api.missed());
  const [showAll, setShowAll] = useState(false);
  const [viewing, setViewing] = useState<MissedRow | null>(null);
  const act = useAction();
  const rows = (list.data ?? []).filter((r) => showAll || r.status === 'open');

  const doIt = (r: MissedRow, what: 'queue' | 'hide') => act.run(async () => {
    if (what === 'queue') await api.queueMissed(r.messageId); else await api.hideMissed(r.messageId);
    setViewing(null);
    await list.reload(); await refreshSummary();
  }, `${what}:${r.messageId}`);
  const open = (list.data ?? []).filter((r) => r.status === 'open').length;
  const clearAll = () => {
    if (!window.confirm(t('missed.clearAllConfirm', { n: open }))) return;
    void act.run(async () => { await api.hideAllMissed(); await list.reload(); await refreshSummary(); }, 'hide-all');
  };

  return (
    <div className="space-y-4">
      <PageTitle>{t('missed.title')}</PageTitle>
      <p className="text-sm text-muted">{t('missed.intro')}</p>
      {settings!.settings.gmailLabels.length === 0 && <Notice tone="warn">{t('missed.noLabel')}</Notice>}
      <Card actions={<>
        {open > 0 && (
          <Button variant="secondary" loading={act.is('hide-all')} disabled={act.busy} onClick={clearAll}>{t('missed.clearAll')}</Button>
        )}
        <label className="flex min-h-8 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-5" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> {t('missed.showAll')}
        </label>
      </>}>
        <ErrorText>{act.error}</ErrorText>
        {list.loading && !list.data ? <Loading rows={4} /> : list.error ? <ErrorText>{list.error}</ErrorText> : rows.length === 0 ? <Empty /> : (
          <ul>
            {rows.map((r) => (
              <li key={r.messageId} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 ${rowCls}`}>
                <div className="min-w-0">
                  <button type="button" className="text-start font-semibold underline-offset-2 hover:text-accent hover:underline [overflow-wrap:anywhere]"
                    onClick={() => setViewing(r)}><bdi>{r.subject || '—'}</bdi></button>
                  <div className="text-xs text-muted [overflow-wrap:anywhere]">
                    <bdi className="ltr">{r.sender ?? '—'}</bdi> · {fmtDateTime(r.receivedAt)}
                    {r.status !== 'open' && <> · {t(`missed.status.${r.status}` as MessageKey)}</>}
                  </div>
                </div>
                {r.status === 'open' && (
                  <div className="flex gap-2">
                    <Button variant="ghost" disabled={act.busy} onClick={() => setViewing(r)}>{t('missed.view')}</Button>
                    <Button loading={act.is(`queue:${r.messageId}`)} disabled={act.busy} onClick={() => doIt(r, 'queue')}>{t('missed.queue')}</Button>
                    <Button variant="secondary" loading={act.is(`hide:${r.messageId}`)} disabled={act.busy} onClick={() => doIt(r, 'hide')}>{t('missed.hide')}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {viewing && (
        <MissedViewer row={viewing} onClose={() => setViewing(null)} busy={act.busy} error={act.error}
          queueing={act.is(`queue:${viewing.messageId}`)} hiding={act.is(`hide:${viewing.messageId}`)}
          onQueue={() => doIt(viewing, 'queue')} onHide={() => doIt(viewing, 'hide')} />
      )}
    </div>
  );
}

/** The email as it arrived, with its attachments, so the owner can decide before queueing or hiding it. */
function MissedViewer({ row, onClose, onQueue, onHide, busy, queueing, hiding, error }: {
  row: MissedRow; onClose: () => void; onQueue: () => void; onHide: () => void;
  busy: boolean; queueing: boolean; hiding: boolean; error: string | null;
}) {
  const preview = useLoad<MissedPreview>(() => api.missedPreview(row.messageId), [row.messageId]);
  const [tab, setTab] = useState<'body' | number>('body');
  const [images, setImages] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [onClose]);
  const p = preview.data;
  const att = typeof tab === 'number' ? p?.attachments.find((a) => a.index === tab) : undefined;
  const tabCls = (on: boolean) => `min-h-9 shrink-0 rounded-full px-3 text-sm font-semibold transition-colors ${
    on ? 'bg-accent text-white' : 'bg-ground-deep text-ink hover:bg-line-strong'}`;

  return (
    <>
      <button type="button" aria-label={t('common.cancel')} className="fixed inset-0 z-40 bg-ink/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby="missed-view-title"
        className="fixed inset-0 z-50 flex flex-col bg-white sm:inset-6 sm:mx-auto sm:max-w-4xl sm:rounded-2xl sm:shadow-soft">
        <div className="flex items-start gap-3 border-b border-line p-4">
          <div className="min-w-0 flex-1">
            <p id="missed-view-title" className="font-semibold [overflow-wrap:anywhere]"><bdi>{p?.subject || row.subject || '—'}</bdi></p>
            <p className="text-xs text-muted [overflow-wrap:anywhere]">
              <bdi className="ltr">{p?.sender || row.sender || '—'}</bdi> · {fmtDateTime(p?.receivedAt ?? row.receivedAt)}
            </p>
          </div>
          <a href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(row.messageId)}`} target="_blank" rel="noreferrer"
            className="hidden min-h-9 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent hover:bg-accent-tint sm:inline-flex">
            {t('missed.openInGmail')} <Icon name="out" className="size-4" />
          </a>
          <button type="button" aria-label={t('common.cancel')} onClick={onClose}
            className="grid size-9 shrink-0 place-items-center rounded-xl hover:bg-ground-deep"><Icon name="close" /></button>
        </div>
        {preview.error ? <div className="p-4"><ErrorText>{preview.error}</ErrorText></div> : !p ? <div className="p-4"><Loading rows={6} /></div> : (
          <>
            <div className="flex items-center gap-2 overflow-x-auto border-b border-line px-4 py-2">
              <button type="button" className={tabCls(tab === 'body')} onClick={() => setTab('body')}>{t('missed.body')}</button>
              {p.attachments.map((a) => (
                <button key={a.index} type="button" className={`${tabCls(tab === a.index)} max-w-56 truncate`} title={a.name}
                  onClick={() => setTab(a.index)}>
                  {t(`missed.attachment.${a.kind}` as MessageKey)} · <bdi>{a.name}</bdi>
                </button>
              ))}
              {p.attachments.length === 0 && <span className="text-xs text-muted">{t('missed.noAttachments')}</span>}
              {tab === 'body' && p.hasHtml && !images && (
                <Button variant="ghost" className="ms-auto shrink-0" title={t('missed.imagesHint')} onClick={() => setImages(true)}>
                  {t('missed.showImages')}
                </Button>
              )}
            </div>
            <div className="min-h-0 flex-1 bg-ground p-2">
              {att?.kind === 'image' ? (
                <div className="grid h-full place-items-center overflow-auto">
                  <img src={api.missedAttachmentUrl(row.messageId, att.index)} alt={att.name} className="max-h-full max-w-full rounded-xl" />
                </div>
              ) : (
                <iframe key={`${tab}:${images}`} title={t('missed.viewTitle')}
                  src={att ? api.missedAttachmentUrl(row.messageId, att.index) : api.missedBodyUrl(row.messageId, images)}
                  sandbox={att ? undefined : 'allow-popups allow-popups-to-escape-sandbox'}
                  className="h-full w-full rounded-xl border border-line bg-white" />
              )}
            </div>
          </>
        )}
        {row.status === 'open' && (
          <div className="border-t border-line p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <ErrorText>{error}</ErrorText>
            <div className="flex gap-2">
              <Button className="flex-1 sm:flex-none" loading={queueing} disabled={busy} onClick={onQueue}>{t('missed.queue')}</Button>
              <Button variant="secondary" className="flex-1 sm:flex-none" loading={hiding} disabled={busy} onClick={onHide}>{t('missed.hide')}</Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
