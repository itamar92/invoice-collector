import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import type { EmailLink, ExtractedFields, ItemDetail as ItemDetailT, ItemState, Reason, Reapplied, RecipeCheck, Reread, Space } from '../api.js';
import { RecipeCheckView } from '../components/RecipeCheck.js';
import { ScanPaper } from '../components/ScanPaper.js';
import { prepare } from '../components/UploadReceipt.js';
import {
  AiThinking, Button, Card, ErrorText, Field, fmtDateTime, hintCls, Icon, inputCls, itemTitle, Loading, Notice, reasonLabel, rowCls,
  setFlash, StateBadge, stateLabel, usageText, useAction, useApp, useLoad,
} from '../components/ui.js';
import { t } from '../i18n/he.js';
import type { MessageKey } from '../i18n/he.js';

const EDITABLE: ItemState[] = ['needs_attention', 'awaiting_vendor', 'awaiting_backfill_approval', 'ready'];
/** Filed (and maybe sent): the details can still be fixed, in the app's record only. */
const PROCESSED: ItemState[] = ['stored', 'done'];
const DOC_TYPES = ['tax_invoice', 'receipt', 'tax_invoice_receipt', 'credit_note', 'other'] as const;

type FieldKey = Exclude<keyof ExtractedFields, 'vatConfirmed'>;
type Draft = Record<FieldKey, string>;
const KEYS: FieldKey[] = [
  'vendorName', 'vendorTaxId', 'docType', 'docNumber', 'issueDate', 'total', 'vat', 'net', 'currency',
  'allocationNumber', 'description', 'category',
];
const NUMERIC = new Set<FieldKey>(['total', 'vat', 'net']);

/** What reading a document again did, in one line. */
function rereadNote(r: Reread): string {
  if (!r.ai) return t('item.reread.noAi');
  const parts: string[] = [];
  if (r.policy === 'read') parts.push(t('item.reread.policy'));
  if (r.policy === 'kept') parts.push(t('item.reread.policyKept'));
  if (r.things === 'read') parts.push(t('item.reread.things'));
  if (r.policy === 'pending' || r.things === 'pending') parts.push(t('item.reread.pending'));
  if (r.policy === 'failed' || r.things === 'failed') parts.push(t('item.reread.failed'));
  return parts.length ? parts.join(' ') : t('item.reread.nothing');
}

const toDraft = (f: ExtractedFields | null): Draft =>
  Object.fromEntries(KEYS.map((k) => [k, f?.[k] == null ? '' : String(f[k])])) as Draft;

/** Only the changed fields, typed for the API ('' → null, numbers parsed). Returns null on a bad number. */
function diff(draft: Draft, orig: Draft): Partial<ExtractedFields> | null {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    if (draft[k] === orig[k]) continue;
    const v = draft[k].trim();
    if (NUMERIC.has(k)) {
      if (v === '') { out[k] = null; continue; }
      const n = Number(v.replace(/,/g, ''));
      if (!Number.isFinite(n)) return null;
      out[k] = n;
    } else out[k] = v === '' ? null : v;
  }
  return out as Partial<ExtractedFields>;
}

export default function ItemDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { settings, refreshSummary } = useApp();
  const load = useLoad(() => api.item(id), [id]);
  const item = load.data;
  const [draft, setDraft] = useState<Draft>(toDraft(null));
  const [vatOk, setVatOk] = useState(false);
  const [problems, setProblems] = useState<Reason[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [reparseNote, setReparseNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const act = useAction();
  const [removeOpen, setRemoveOpen] = useState(false);
  const [ignoreVendor, setIgnoreVendor] = useState(false);
  const [replacing, setReplacing] = useState(false);
  // Arriving straight from an upload: say what happened to the file.
  const uploaded = (useLocation().state as { uploaded?: 'new' | 'duplicate' } | null)?.uploaded;

  useEffect(() => { if (item) { setDraft(toDraft(item.fields)); setVatOk(!!item.fields?.vatConfirmed); } }, [item]);

  if (load.loading && !item) return <Loading rows={4} />;
  if (!item) return <ErrorText>{load.error}</ErrorText>;

  const orig = toDraft(item.fields);
  const processed = PROCESSED.includes(item.state);
  const editable = EDITABLE.includes(item.state) || processed;
  const fieldPatch = diff(draft, orig);
  // The VAT approval travels with the fields; it only matters while the VAT does not add up.
  const patch = fieldPatch === null ? null
    : vatOk !== !!item.fields?.vatConfirmed ? { ...fieldPatch, vatConfirmed: vatOk } : fieldPatch;
  const dirty = patch !== null && Object.keys(patch).length > 0;
  const vatQuestion = vatOk || item.reason === 'vat_mismatch' || problems.includes('vat_mismatch');
  // Private categories are offered only while the private side is on, and not for a business document.
  const split = settings!.settings.privateSpace;
  const categories = settings!.settings.categories.filter((c) => !c.private || (split && item.space === 'private')).map((c) => c.name);
  const canMove = split && item.state !== 'dismissed' && item.state !== 'ignored';
  const moveTo = (space: Space) => {
    const ask = [t(`space.confirm.${space}`)];
    if (item.storagePath) ask.push(t('space.confirm.filed'));
    if (space === 'private' && item.accountingRef) ask.push(t('space.confirm.sent'));
    if (space === 'business' && item.state === 'done' && !item.accountingRef && item.emailMode !== 'backfill') ask.push(t('space.confirm.resend'));
    if (!window.confirm(ask.join('\n\n'))) return;
    void act.run(async () => {
      const r = await api.setSpace(item.id, space);
      const parts = [t(`space.moved.${space}`)];
      if (r.moved) parts.push(t('space.fileMoved'));
      if (r.oldCopy === 'left') parts.push(t('space.oldCopyLeft'));
      if (r.sentBefore) parts.push(t('space.sentBefore'));
      await refresh(parts.join(' '));
    }, 'space');
  };

  const refresh = async (note: string | null) => { await load.reload(); await refreshSummary(); setMsg(note); };
  /** Done with this document: back to the list (and the spot in it) the user came from, with the outcome. */
  const leave = async (note: string) => {
    await refreshSummary();
    setFlash(note);
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1); else navigate('/attention', { replace: true });
  };
  /** A filed document: save the fix and stay on the page (the state does not change). */
  const fix = () => act.run(async () => {
    setMsg(null);
    const r = await api.saveFields(item.id, patch!);
    setProblems(r.problems);
    await refresh(t('item.fixSaved'));
  }, 'save');
  const save = (andSend: boolean) => act.run(async () => {
    setMsg(null);
    let valid = item.state === 'ready';
    if (dirty) {
      const r = await api.saveFields(item.id, patch!);
      setProblems(r.problems);
      valid = r.valid;
    }
    if (!valid) { await refresh(null); return; } // still something to fix: stay here
    if (andSend) {
      try { await api.runWorker(); } catch { /* the worker picks it up on its next tick anyway */ }
      await leave(t('item.sentNamed', { name: itemTitle(item) }));
    } else await leave(t('item.savedNamed', { name: itemTitle(item) }));
  }, andSend ? 'send' : 'save');
  const reparse = () => {
    if (dirty || item.provenance === 'manual') { if (!window.confirm(t('item.reparseConfirm'))) return; }
    void act.run(async () => {
      setMsg(null); setProblems([]);
      const r = await api.reparse(item.id);
      await load.reload(); await refreshSummary();
      if (r.outcome === 'invalid') {
        setReparseNote({ tone: 'warn', text: `${t('item.reparse.invalid')} ${r.problems.map(reasonLabel).join(', ')}` });
        return;
      }
      setReparseNote({ tone: r.outcome === 'updated' || r.outcome === 'same' ? 'ok' : 'warn', text: t(`item.reparse.${r.outcome}` as MessageKey) });
    }, 'reparse');
  };
  const retry = () => act.run(async () => {
    const r = await api.retry(item.id);
    // An item without a document was read from Gmail again right away: say whether that found it.
    if (r.refetched === undefined) await leave(t('item.retriedNamed', { name: itemTitle(item) }));
    else if (r.refetched > 0) await leave(t('item.refetchedNamed', { name: itemTitle(item) }));
    else await refresh(t('item.refetchFailed'));
  }, 'retry');
  // Set aside as the receipt of a tax invoice already on file (only the invoice counts as the expense).
  const invoiceOf = item.state === 'ignored'
    ? item.events.map((e) => /^receipt_of_invoice:(.+)$/.exec(e.note ?? '')?.[1]).filter(Boolean).pop() ?? null
    : null;
  // Meta's own receipt PDF could not be downloaded, so this document was built from the receipt email.
  const madeFromEmail = item.events.some((e) => (e.note ?? '').startsWith('made_from_email:'));
  // Built from the vendor's own invoice data because its PDF needs a login (Kvish 6).
  const madeFromVendorData = item.events.some((e) => (e.note ?? '') === 'made_from_vendor_data:kvish6');
  // Handed in by the owner for an email whose link gave no PDF; 'page' when it is the vendor's page printed as a PDF.
  const attached = item.events.map((e) => /^attached_by_owner:([a-z]+):?[^;]*;from:(.+)$/.exec(e.note ?? '')).find(Boolean) ?? null;
  const canDetach = !!attached && !item.storagePath && !item.accountingRef && !['done', 'ignored', 'dismissed'].includes(item.state);
  const detach = () => {
    if (!window.confirm(t('item.detachConfirm'))) return;
    void act.run(async () => {
      const r = await api.detach(item.id);
      await refreshSummary();
      navigate(`/items/${r.id}`, { replace: true });
    }, 'detach');
  };
  const keepReceipt = () => act.run(async () => {
    await api.keepReceipt(item.id);
    await leave(t('item.receiptKeptNamed', { name: itemTitle(item) }));
  }, 'keep-receipt');
  const dismiss = () => {
    if (!window.confirm(t(item.storagePath ? 'item.dismissFiledConfirm' : 'item.dismissConfirm'))) return;
    void act.run(async () => { await api.dismiss(item.id); await leave(t('item.dismissedNamed', { name: itemTitle(item) })); }, 'dismiss');
  };
  const remove = () => act.run(async () => {
    const r = await api.remove(item.id, ignoreVendor);
    const parts = [t('remove.done', { name: itemTitle(item) })];
    if (r.storage === 'removed' || r.storage === 'not_found' || r.storage === 'failed') parts.push(t(`remove.storage.${r.storage}`));
    if (r.morning === 'removed') parts.push(t('remove.morning.removed'));
    if (r.morning === 'manual') {
      const k = `remove.morning.${r.morningReason}`;
      parts.push(['approved_expense', 'sent_by_email', 'draft_not_found'].includes(r.morningReason ?? '') ? t(k as MessageKey) : t('remove.morning.manual'));
    }
    await leave(parts.join(' '));
  }, 'remove');
  const restore = () => act.run(async () => {
    await api.restore(item.id);
    await refresh(t('item.restoredNamed', { name: itemTitle(item) }));
  }, 'restore');
  /** Saves the owner's corrections (if any) so the recipe writer reads them as the right answer; returns the vendor. */
  const saveForRecipe = async (): Promise<string | null> => {
    if (!dirty) return item.vendorKey;
    const r = await api.saveFields(item.id, patch!);
    setProblems(r.problems);
    await load.reload(); await refreshSummary();
    return r.item.vendorKey;
  };

  const input = (k: FieldKey, extra: { type?: string; ltr?: boolean } = {}) => (
    <input type={extra.type ?? 'text'} inputMode={NUMERIC.has(k) ? 'decimal' : undefined} disabled={!editable}
      className={`${inputCls} ${extra.ltr ? 'ltr' : ''}`} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
  );

  return (
    <div className="space-y-4">
      <div>
        <button type="button" onClick={() => navigate(-1)} className="mb-1 inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-accent">
          <Icon name="back" className="size-4" />{t('common.back')}
        </button>
        <h1 className="display text-[26px] md:text-3xl">{itemTitle(item)}</h1>
        <div className="mt-1.5"><StateBadge state={item.state} /></div>
      </div>
      {item.reason && item.state === 'needs_attention' && <ErrorText>{t('common.reason')}: {reasonLabel(item.reason)}</ErrorText>}
      <SourceEmail item={item} />
      {/* No document yet: getting it is the job here, so it comes before the (empty) fields. */}
      {item.state === 'needs_attention' && !item.hasPdf && item.email && (
        <Card title={t('item.getDoc.title')}>
          <GetDocument itemId={item.id} onDone={async (r) => {
            await refreshSummary();
            navigate(`/items/${r.id}`, { replace: true, state: { uploaded: r.duplicate ? 'duplicate' : 'new' } });
          }} />
        </Card>
      )}
      {uploaded && !msg && !(uploaded === 'new' && item.state === 'needs_attention') && <Notice tone={uploaded === 'new' ? 'ok' : 'warn'}>{t(`upload.${uploaded}`)}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      {madeFromEmail && <Notice tone="warn">{t('item.madeFromEmail')}</Notice>}
      {madeFromVendorData && <Notice tone="warn">{t('item.madeFromKvish6')}</Notice>}
      {attached && (
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 text-sm ${attached[1] === 'page' ? 'bg-warn-tint' : 'bg-info-tint'}`}>
          <span className="min-w-0 flex-1">{t(attached[1] === 'page' ? 'item.fromPage' : 'item.attachedByOwner')}</span>
          {canDetach && <Button variant="ghost" loading={act.is('detach')} disabled={act.busy} onClick={detach}>{t('item.detach')}</Button>}
        </div>
      )}
      {invoiceOf && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-info-tint px-3 py-2 text-sm">
          <span>{t('item.receiptSetAside')}</span>
          <Link className="font-semibold text-accent underline" to={`/items/${invoiceOf}`}>{t('item.openInvoice')}</Link>
          <Button variant="ghost" className="ms-auto" loading={act.is('keep-receipt')} disabled={act.busy} onClick={keepReceipt}>{t('item.keepReceipt')}</Button>
        </div>
      )}

      {split && (
        <div className="panel flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className="font-semibold">{t('space.title')}: {t(`space.${item.space}`)}</span>
          <span className="text-xs text-muted">({t(item.spaceOverride ? 'space.own' : 'space.fromVendor')})</span>
          <span className="basis-full text-[13px] text-muted sm:basis-auto sm:flex-1">{t(`space.itemHint.${item.space}`)}</span>
          {canMove && (
            <Button variant="secondary" className="ms-auto" loading={act.is('space')} disabled={act.busy}
              onClick={() => moveTo(item.space === 'private' ? 'business' : 'private')}>
              {t(item.space === 'private' ? 'space.moveTo.business' : 'space.moveTo.private')}
            </Button>
          )}
        </div>
      )}

      {split && item.fields && (
        <div className="panel flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <Icon name="box" className="text-accent-deep" />
          {item.thing && !item.thing.hidden ? (
            <>
              <span className="flex-1">{item.thing.count > 1 ? t('things.item.inMany', { n: item.thing.count }) : t('things.item.in')}</span>
              <Link to={`/private/things#thing-${item.thing.id}`} className="font-semibold text-accent underline">{t('things.item.open')}</Link>
            </>
          ) : (
            <>
              <span className="flex-1 text-muted">{t('things.item.hint')}</span>
              <Button variant="secondary" loading={act.is('thing')} disabled={act.busy}
                onClick={() => act.run(async () => { await api.addThingFromItem(item.id); await load.reload(); }, 'thing')}>
                {t('things.item.add')}
              </Button>
            </>
          )}
        </div>
      )}

      {split && (item.kind === 'insurance' || item.policy) && (
        <div className="panel flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <Icon name="shield" className="text-accent-deep" />
          {item.policy && !item.policy.hidden ? (
            <>
              <span className="flex-1">{t('ins.item.in')}</span>
              <Link to={`/private/insurance#policy-${item.policy.id}`} className="font-semibold text-accent underline">{t('ins.item.open')}</Link>
            </>
          ) : (
            <>
              <span className="flex-1 text-muted">{t('ins.item.hint')}</span>
              <Button variant="secondary" loading={act.is('policy')} disabled={act.busy}
                onClick={() => act.run(async () => { await api.addPolicyFromItem(item.id); await load.reload(); }, 'policy')}>
                {t('ins.item.add')}
              </Button>
            </>
          )}
        </div>
      )}

      {/* A private document: have the AI read it again, or swap it for a new scan of the paper. */}
      {split && item.space === 'private' && item.hasPdf && item.state !== 'dismissed' && (replacing ? (
        <ScanPaper title={t('item.replace.title')} saveLabel={t('item.replace.save')} onClose={() => setReplacing(false)}
          onSave={async (paper) => {
            if (item.storagePath && !window.confirm(t('item.replace.confirmFiled'))) return;
            const r = await api.replace(item.id, paper.body, paper.name, paper.pages);
            await refreshSummary();
            setReplacing(false);
            navigate(`/items/${r.id}`, { replace: true, state: { uploaded: 'new' } });
          }}>
          <p className="text-sm text-muted">{t('item.replace.hint')}</p>
        </ScanPaper>
      ) : (
        <div className="panel flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <Icon name="refresh" className="text-accent-deep" />
          <span className="min-w-0 flex-1 text-muted">{t('item.reread.hint')}</span>
          <Button variant="secondary" loading={act.is('reread')} disabled={act.busy}
            onClick={() => act.run(async () => {
              const r = await api.reread(item.id);
              await refresh(rereadNote(r));
            }, 'reread')}>
            <Icon name="refresh" className="size-4" />{t('item.reread')}
          </Button>
          {!item.accountingRef && (
            <Button variant="secondary" disabled={act.busy} onClick={() => setReplacing(true)}>
              <Icon name="camera" className="size-4" />{t('item.replace')}
            </Button>
          )}
        </div>
      ))}
      {act.is('reread') && <AiThinking title={t('item.reread.busy')} />}

      {/* Phone: fields first, the document below. Desktop: side by side, the document stays in view. */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        <Card title={t('item.fields')}>
          {!editable && <p className="mb-2 text-xs text-muted">{t('item.readOnly')}</p>}
          {processed && <p className="mb-2 rounded-xl bg-info-tint px-3 py-2 text-xs">{t(item.accountingRef ? 'item.fixHintSent' : 'item.fixHint')}</p>}
          <div className="grid grid-cols-6 gap-x-2.5 gap-y-2.5">
            <Field className="col-span-6" label={t('field.vendorName')}>{input('vendorName')}</Field>
            <Field className="col-span-2" label={t('field.total')}>{input('total', { ltr: true })}</Field>
            <Field className="col-span-2" label={t('field.vat')}>{input('vat', { ltr: true })}</Field>
            <Field className="col-span-2" label={t('field.net')}>{input('net', { ltr: true })}</Field>
            <Field className="col-span-3" label={t('field.issueDate')}>{input('issueDate', { type: 'date', ltr: true })}</Field>
            <Field className="col-span-3" label={t('field.currency')}>{input('currency', { ltr: true })}</Field>
            <Field className="col-span-3" label={t('field.docType')}>
              <select disabled={!editable} className={inputCls} value={draft.docType} onChange={(e) => setDraft({ ...draft, docType: e.target.value })}>
                <option value="">{t('field.choose')}</option>
                {DOC_TYPES.map((d) => <option key={d} value={d}>{t(`docType.${d}` as MessageKey)}</option>)}
              </select>
            </Field>
            <Field className="col-span-3" label={t('field.docNumber')}>{input('docNumber', { ltr: true })}</Field>
            <Field className="col-span-6" label={t('field.category')}>
              <select disabled={!editable} className={inputCls} value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>
                <option value="">{t('field.choose')}</option>
                {[...new Set([...categories, ...(draft.category ? [draft.category] : [])])].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field className="col-span-3" label={t('field.vendorTaxId')}>{input('vendorTaxId', { ltr: true })}</Field>
            <Field className="col-span-3" label={t('field.allocationNumber')}>{input('allocationNumber', { ltr: true })}</Field>
            <Field className="col-span-6" label={t('field.description')}>{input('description')}</Field>
            {vatQuestion && (
              <label className="col-span-6 flex items-start gap-2 rounded-xl bg-warn-tint p-3 text-sm">
                <input type="checkbox" className="mt-0.5 size-5" disabled={!editable} checked={vatOk} onChange={(e) => setVatOk(e.target.checked)} />
                <span><span className="font-semibold">{t('item.vatConfirm')}</span><span className="block text-xs text-muted">{t('item.vatConfirmHint')}</span></span>
              </label>
            )}
          </div>

          {reparseNote && <div className="mt-3"><Notice tone={reparseNote.tone}>{reparseNote.text}</Notice></div>}
          {patch === null && <ErrorText>{t('error.invalid_request')}</ErrorText>}
          {problems.length > 0 && (
            <div className="mt-3 rounded-xl bg-warn-tint p-3 text-sm">
              {t('item.invalid')}
              <ul className="list-disc ps-5">{problems.map((p) => <li key={p}>{reasonLabel(p)}</li>)}</ul>
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {processed && <Button loading={act.is('save')} disabled={!dirty || act.busy} onClick={fix}>{t('item.fixSave')}</Button>}
            {editable && !processed && <Button loading={act.is('save')} disabled={!dirty || act.busy} onClick={() => save(false)}>{t('item.save')}</Button>}
            {editable && !processed && item.emailMode !== 'backfill' && <Button variant="secondary" loading={act.is('send')} disabled={act.busy || patch === null || (!dirty && item.state !== 'ready')} onClick={() => save(true)}>{t('item.saveSend')}</Button>}
            {editable && !processed && !item.storagePath && item.hasText && <Button variant="ghost" loading={act.is('reparse')} disabled={act.busy} onClick={reparse}>{t('item.reparse')}</Button>}
            {item.state === 'needs_attention' && <Button variant="secondary" loading={act.is('retry')} disabled={act.busy} onClick={retry}>{t('item.retry')}</Button>}
            {(item.state === 'dismissed' || (item.state === 'ignored' && !invoiceOf)) && <Button variant="secondary" loading={act.is('restore')} disabled={act.busy} onClick={restore}>{t('item.restore')}</Button>}
            {item.state !== 'dismissed' && item.state !== 'ignored' && !(item.storagePath || item.accountingRef) && <Button variant="danger" className="ms-auto" loading={act.is('dismiss')} disabled={act.busy} onClick={dismiss}>{t('item.dismiss')}</Button>}
            {(item.storagePath || item.accountingRef) && !removeOpen && <Button variant="danger" className="ms-auto" disabled={act.busy} onClick={() => setRemoveOpen(true)}><Icon name="trash" />{t('remove.button')}</Button>}
          </div>
          {removeOpen && (
            <div className="mt-3 space-y-2 rounded-xl border border-alert/40 bg-alert-tint p-3 text-sm">
              <div className="font-semibold text-alert-deep">{t('remove.title')}</div>
              <p>{t('remove.body')}</p>
              {item.storagePath && <p>{t('remove.bodyFiled')}</p>}
              {item.accountingRef && <p>{t('remove.bodySent')}</p>}
              {item.vendorKey && (
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" className="size-5" checked={ignoreVendor} onChange={(e) => setIgnoreVendor(e.target.checked)} />
                  {t('remove.ignoreVendor', { name: item.fields?.vendorName || item.vendorKey })}
                </label>
              )}
              <div className="flex gap-2">
                <Button variant="danger" loading={act.is('remove')} disabled={act.busy} onClick={remove}><Icon name="trash" />{t('remove.confirm')}</Button>
                <Button variant="secondary" className="bg-white" disabled={act.busy} onClick={() => setRemoveOpen(false)}>{t('common.cancel')}</Button>
              </div>
            </div>
          )}
          <ErrorText>{act.error}</ErrorText>

          {item.hasText && !processed && (editable || item.vendorKey) && (
            <RecipeFromFix canSave={patch !== null} dirty={dirty} disabled={act.busy} saveFirst={saveForRecipe} onRecipeSaved={() => void refreshSummary()} />
          )}

          <dl className="mt-4 space-y-1 text-xs text-muted">
            {item.attachmentName && <div><dt className="inline font-semibold">{t('item.attachment')}: </dt><dd className="inline"><bdi>{item.attachmentName}</bdi></dd></div>}
            {item.provenance && <div><dt className="inline font-semibold">{t('item.provenance')}: </dt><dd className="inline">{t(`item.provenance.${item.provenance}` as MessageKey)}</dd></div>}
            {item.aiUsage.calls > 0 && <div><dt className="inline font-semibold">{t('item.aiUsage')}: </dt><dd className="num inline">{usageText(item.aiUsage)}</dd></div>}
            {item.storagePath && <div><dt className="inline font-semibold">{t('item.storagePath')}: </dt><dd className="inline"><bdi className="ltr break-all font-mono">{item.storagePath}</bdi></dd></div>}
            {item.accountingRef && <div><dt className="inline font-semibold">{t('item.accounting')}: </dt><dd className="inline"><bdi className="ltr break-all font-mono">{item.accountingMode} · {item.accountingRef}</bdi></dd></div>}
          </dl>
        </Card>

        <Card title={t('item.pdfTitle')} className="lg:sticky lg:top-8 lg:self-start">
          {item.hasPdf
            ? <iframe title={t('item.pdfTitle')} src={api.pdfUrl(item.id)} className="h-[70dvh] w-full rounded-xl border border-line bg-ground lg:h-[calc(100dvh-10rem)]" />
            : <p className="text-sm text-muted">{t('item.noPdf')}</p>}
        </Card>
      </div>

      <Card title={t('item.history')}>
        <ol className="text-sm">
          {item.events.map((e, i) => (
            <li key={i} className={`flex flex-wrap gap-x-3 gap-y-0.5 py-1.5 ${rowCls}`}>
              <span className="num text-muted">{fmtDateTime(e.at)}</span>
              <span>{e.from && e.from !== e.to ? `${stateLabel(e.from)} ← ` : ''}{stateLabel(e.to)}</span>
              {e.note && <bdi className="ltr break-all font-mono text-xs text-muted">{e.note}</bdi>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

/** Which email the document came from, with a link to it, and what exactly went wrong when nothing was read. */
function SourceEmail({ item }: { item: ItemDetailT }) {
  const e = item.email;
  if (!e) return null;
  // Placeholder of an email whose link failed: the first history note keeps the host and the error.
  const detail = item.state === 'needs_attention' && !item.hasPdf
    ? item.events.map((x) => x.note ?? '').find((n) => /^(link_\w+|no_document): /.test(n))?.replace(/^[\w]+: /, '') ?? null
    : null;
  return (
    <div className="panel space-y-1.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold"><Icon name="mail" className="size-4" />{t('item.email')}</span>
        {e.gmailUrl && (
          <a href={e.gmailUrl} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-9 items-center gap-1 font-semibold text-accent underline">
            {t('item.email.open')}<Icon name="out" className="size-4" />
          </a>
        )}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        {e.sender && <><dt className="text-muted">{t('item.email.from')}</dt><dd className="break-all"><bdi className="ltr">{e.sender}</bdi></dd></>}
        {e.subject && <><dt className="text-muted">{t('item.email.subject')}</dt><dd className="[overflow-wrap:anywhere]"><bdi>{e.subject}</bdi></dd></>}
        {e.receivedAt && <><dt className="text-muted">{t('item.email.received')}</dt><dd className="num">{fmtDateTime(e.receivedAt)}</dd></>}
        {detail && <><dt className="text-muted">{t('item.failDetail')}</dt><dd className="[overflow-wrap:anywhere]"><bdi className="ltr font-mono text-xs">{detail}</bdi></dd></>}
      </dl>
    </div>
  );
}

/**
 * The recipe read this document wrong: the owner corrects the fields above, then asks the AI for a new recipe that
 * reads them that way. The corrections are saved first (they are what the recipe must reproduce); the new recipe
 * is saved only when the owner presses save.
 */
function RecipeFromFix({ canSave, dirty, disabled, saveFirst, onRecipeSaved }: {
  canSave: boolean; dirty: boolean; disabled: boolean; saveFirst: () => Promise<string | null>; onRecipeSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [draft, setDraft] = useState<{
    vendorKey: string; recipe: Record<string, unknown>; reproduces: boolean; check: RecipeCheck; text: string; usage: Parameters<typeof usageText>[0];
  } | null>(null);
  const [savedRecipe, setSavedRecipe] = useState<Reapplied | null>(null);
  const act = useAction();
  const { id = '' } = useParams();

  const build = () => act.run(async () => {
    setDraft(null); setSavedRecipe(null);
    const vendorKey = await saveFirst();
    if (!vendorKey) throw new Error(t('item.recipeFix.noVendor'));
    const r = await api.regenerateRecipe(vendorKey, id, comment.trim());
    setDraft({ vendorKey, ...r });
  }, 'build');
  const keep = () => act.run(async () => {
    if (!draft) return;
    const r = await api.saveRecipe(draft.vendorKey, draft.recipe);
    setSavedRecipe(r.reapplied);
    onRecipeSaved();
  }, 'keep');

  if (!open) {
    return (
      <div className="mt-4 rounded-xl border border-dashed border-line-strong p-3">
        <div className="text-sm font-semibold">{t('item.recipeFix.title')}</div>
        <p className={`mt-0.5 ${hintCls}`}>{t('item.recipeFix.teaser')}</p>
        <Button variant="ghost" className="mt-1 -ms-2" onClick={() => setOpen(true)}>{t('item.recipeFix.open')}</Button>
      </div>
    );
  }
  return (
    <div className="mt-4 space-y-2 rounded-xl border border-line bg-ground p-3">
      <div className="text-sm font-semibold">{t('item.recipeFix.title')}</div>
      <ol className="list-decimal space-y-0.5 ps-5 text-xs text-muted">
        <li>{t('item.recipeFix.step1')}</li>
        <li>{t('item.recipeFix.step2')}</li>
        <li>{t('item.recipeFix.step3')}</li>
      </ol>
      {dirty && <Notice tone="info">{t('item.recipeFix.willSave')}</Notice>}
      <label className="block text-xs">
        <span className="mb-0.5 block font-semibold text-muted">{t('vendors.regen.comment')}</span>
        <textarea className={`${inputCls} h-20 py-2`} value={comment} maxLength={2000} disabled={act.busy}
          placeholder={t('vendors.regen.placeholder')} onChange={(e) => setComment(e.target.value)} />
      </label>
      {act.is('build')
        ? <AiThinking title={t('item.recipeFix.thinking')} hint={t('item.recipeFix.thinkingHint')} />
        : (
          <Button variant="secondary" className="bg-white" disabled={disabled || act.busy || !canSave} onClick={build}>
            {t('item.recipeFix.run')}
          </Button>
        )}
      {draft && (
        <div className="space-y-2">
          <Notice tone={draft.reproduces ? 'ok' : 'warn'}>{draft.reproduces ? t('item.recipeFix.ok') : t('item.recipeFix.miss')}</Notice>
          <RecipeCheckView check={draft.check} text={draft.text} />
          <p className="num text-xs text-muted">{t('vendors.regen.usage', { line: usageText(draft.usage) })}</p>
          <details className="text-xs">
            <summary className="cursor-pointer font-semibold text-accent">{t('item.recipeFix.show')}</summary>
            <pre className="ltr mt-1 max-h-64 overflow-auto rounded-lg bg-white p-2 font-mono text-[11px]">{JSON.stringify(draft.recipe, null, 2)}</pre>
          </details>
          {savedRecipe
            ? <Notice tone="ok">{savedRecipe.updated > 0 ? t('item.recipeFix.reapplied', { ...savedRecipe })
              : savedRecipe.checked > 0 ? t('item.recipeFix.reappliedSame', { ...savedRecipe }) : t('item.recipeFix.saved')}</Notice>
            : (
              <div className="flex flex-wrap gap-2">
                <Button loading={act.is('keep')} disabled={act.busy} onClick={keep}>{t('item.recipeFix.keep')}</Button>
                <Button variant="ghost" disabled={act.busy} onClick={build}>{t('item.recipeFix.again')}</Button>
              </div>
            )}
        </div>
      )}
      <ErrorText>{act.error}</ErrorText>
    </div>
  );
}

/**
 * The collector could not get this email's document (its link opened the vendor's web page, a payment page or a
 * login, or no link was found). The owner gets it by hand: open a link from the email, then upload the file they
 * downloaded, or paste the PDF's own address; or let the collector try another link from the email.
 */
function GetDocument({ itemId, onDone }: { itemId: string; onDone: (r: { id: string; duplicate: boolean }) => Promise<void> }) {
  const links = useLoad(() => api.emailLinks(itemId), [itemId]);
  const [url, setUrl] = useState('');
  const act = useAction();
  const fileRef = useRef<HTMLInputElement>(null);

  const fromLink = (u: string, key: string) => act.run(async () => onDone(await api.fromLink(itemId, u.trim())), key);
  const upload = (f: File) => act.run(async () => onDone(await api.attach(itemId, await prepare(f), f.name)), 'upload');

  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="text-muted">{t('item.getDoc.intro')}</p>
        <ol className="mt-1.5 list-decimal space-y-0.5 ps-5 text-xs text-muted">
          <li>{t('item.getDoc.step1')}</li>
          <li>{t('item.getDoc.step2')}</li>
          <li>{t('item.getDoc.step3')}</li>
        </ol>
      </div>

      <section>
        <h3 className="mb-1 text-xs font-semibold text-muted">{t('item.getDoc.links')}</h3>
        {links.loading && !links.data ? <Loading rows={2} />
          : links.error ? <ErrorText>{links.error}</ErrorText>
            : links.data!.links.length === 0 ? <p className="text-xs text-muted">{t('item.getDoc.noLinks')}</p>
              : (
                <ul>
                  {links.data!.links.map((l: EmailLink, i) => (
                    <li key={l.url} className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 ${rowCls}`}>
                      <div className="min-w-0 flex-1">
                        {l.text && <div className="truncate font-semibold"><bdi>{l.text}</bdi></div>}
                        <div className="truncate text-xs text-muted" title={l.url}>
                          <bdi className="ltr font-mono">{l.url.replace(/^https?:\/\//, '')}</bdi>
                        </div>
                      </div>
                      {l.tried && <span className="rounded-full bg-ground px-2 py-0.5 text-[11px] text-muted">{t('item.getDoc.tried')}</span>}
                      <a href={l.url} target="_blank" rel="noreferrer noopener"
                        className="inline-flex min-h-9 items-center gap-1 font-semibold text-accent underline">
                        {t('item.getDoc.open')}<Icon name="out" className="size-4" />
                      </a>
                      {(!l.tried || links.data!.canRender) && (
                        <Button variant="ghost" loading={act.is(`link-${i}`)} disabled={act.busy} onClick={() => fromLink(l.url, `link-${i}`)}>
                          {t('item.getDoc.tryLink')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
      </section>

      {links.data?.canRender && <p className={hintCls}>{t('item.getDoc.browserHint')}</p>}

      <section className="space-y-2">
        <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
        <div className="flex flex-wrap items-center gap-2">
          <Button loading={act.is('upload')} disabled={act.busy} onClick={() => fileRef.current?.click()}>
            <Icon name="share" />{t('item.getDoc.upload')}
          </Button>
          <span className={hintCls}>{t('item.getDoc.uploadHint')}</span>
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim()) void fromLink(url, 'paste'); }}>
          <label className="min-w-0 flex-1">
            <span className="sr-only">{t('item.getDoc.paste')}</span>
            <input type="url" inputMode="url" dir="ltr" className={`${inputCls} ltr`} value={url} disabled={act.busy}
              placeholder={t('item.getDoc.pastePlaceholder')} aria-label={t('item.getDoc.paste')} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <Button type="submit" variant="secondary" loading={act.is('paste')} disabled={act.busy || !url.trim()}>{t('item.getDoc.download')}</Button>
        </form>
      </section>

      {act.busy && <AiThinking title={t('item.getDoc.busy')} hint={t(act.is('upload') ? 'upload.busyHint' : 'item.getDoc.busyHint')} />}
      <ErrorText>{act.error}</ErrorText>
    </div>
  );
}
