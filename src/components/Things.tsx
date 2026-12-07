import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import type { Thing, ThingFields } from '../api.js';
import { t } from '../i18n/he.js';
import { Button, ErrorText, Field, fmtDate, fmtMoney, Icon, inputCls, useAction, useApp } from './ui.js';

const DAY = 86_400_000;
/** A warranty counts as "ending soon" in its last two months. */
export const SOON_DAYS = 60;
const today = () => new Date().toISOString().slice(0, 10);

export type Warranty = { kind: 'none' } | { kind: 'active' | 'soon' | 'ended'; days: number; until: string };
export function warrantyOf(thing: Pick<Thing, 'warrantyUntil'>, now = today()): Warranty {
  if (!thing.warrantyUntil) return { kind: 'none' };
  const days = Math.round((Date.parse(thing.warrantyUntil) - Date.parse(now)) / DAY);
  return { kind: days < 0 ? 'ended' : days <= SOON_DAYS ? 'soon' : 'active', days, until: thing.warrantyUntil };
}
export const matchesThing = (thing: Thing, q: string) => {
  const needle = q.trim().toLowerCase();
  return !needle || [thing.name, thing.model, thing.store, thing.notes, thing.category].some((x) => x?.toLowerCase().includes(needle));
};

export function WarrantyChip({ thing }: { thing: Thing }) {
  const w = warrantyOf(thing);
  if (w.kind === 'none') return null;
  const cls = w.kind === 'active' ? 'bg-ok-tint text-accent-deep' : w.kind === 'soon' ? 'bg-warn-tint text-warn-deep' : 'bg-idle-tint text-muted';
  const text = w.kind === 'active' ? t('things.warranty.active', { date: fmtDate(w.until) })
    : w.kind === 'soon' ? (w.days === 0 ? t('things.warranty.today') : t('things.warranty.soon', { n: w.days }))
      : t('things.warranty.ended', { date: fmtDate(w.until) });
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}><Icon name="shield" className="size-4" />{text}</span>;
}

/** One thing: what it is first, then where/when/how much, then the warranty; the invoice is one tap away. */
export function ThingCard({ thing, onChange }: { thing: Thing; onChange: () => Promise<void> | void }) {
  const [editing, setEditing] = useState(false);
  const meta = [thing.store, thing.purchasedAt && fmtDate(thing.purchasedAt), thing.price != null && fmtMoney(thing.price, thing.currency)].filter(Boolean);
  if (editing) return <li id={`thing-${thing.id}`} className="panel sm:col-span-2"><ThingForm thing={thing} onDone={async () => { setEditing(false); await onChange(); }} onCancel={() => setEditing(false)} /></li>;
  return (
    <li id={`thing-${thing.id}`} className="panel flex scroll-mt-20 flex-col gap-2.5">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="box" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="display text-lg leading-snug">{thing.name}</h3>
          {thing.model && <p className="text-sm"><span className="text-muted">{t('things.model')}: </span><bdi className="font-medium">{thing.model}</bdi></p>}
        </div>
        {thing.space === 'business' && <span className="shrink-0 rounded-md bg-ground-deep px-1.5 py-0.5 text-xs font-medium">{t('things.fromBusiness')}</span>}
      </div>
      {meta.length > 0 && <p className="text-sm text-muted">{meta.join(' · ')}</p>}
      {thing.notes && <p className="whitespace-pre-line rounded-xl bg-ground px-3 py-2 text-sm">{thing.notes}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <WarrantyChip thing={thing} />
        {!thing.warrantyUntil && <button type="button" onClick={() => setEditing(true)} className="inline-flex min-h-8 items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 text-xs font-medium text-muted hover:border-accent hover:text-accent"><Icon name="shield" className="size-4" />{t('things.warranty.add')}</button>}
        <span className="ms-auto flex items-center gap-1">
          {thing.itemId && <Link to={`/items/${encodeURIComponent(thing.itemId)}`} className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent hover:bg-accent-tint"><Icon name="list" className="size-4" />{t('things.openDoc')}</Link>}
          <Button variant="ghost" className="min-h-9" onClick={() => setEditing(true)}><Icon name="pencil" className="size-4" />{t('things.edit')}</Button>
        </span>
      </div>
    </li>
  );
}

const addYears = (date: string, years: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
};

/** Edit a thing, or (no `thing`) type in a new one that has no document. */
export function ThingForm({ thing, onDone, onCancel }: { thing?: Thing; onDone: () => Promise<void> | void; onCancel: () => void }) {
  const { settings } = useApp();
  const [f, setF] = useState({
    name: thing?.name ?? '', model: thing?.model ?? '', store: thing?.store ?? '', purchasedAt: thing?.purchasedAt ?? '',
    price: thing?.price != null ? String(thing.price) : '', warrantyUntil: thing?.warrantyUntil ?? '', notes: thing?.notes ?? '',
  });
  const act = useAction();
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const price = f.price.trim() === '' ? null : Number(f.price);
  const ok = f.name.trim() !== '' && (price === null || (Number.isFinite(price) && price >= 0));
  const save = () => act.run(async () => {
    const fields: ThingFields = {
      name: f.name.trim(), model: f.model.trim() || null, store: f.store.trim() || null, purchasedAt: f.purchasedAt || null,
      price, currency: price === null ? null : thing?.currency ?? settings!.settings.currency,
      warrantyUntil: f.warrantyUntil || null, notes: f.notes.trim() || null,
    };
    if (thing) await api.saveThing(thing.id, fields); else await api.addThing(fields);
    await onDone();
  }, 'save');
  const remove = () => {
    if (!thing || !window.confirm(t(thing.itemId ? 'things.removeConfirmDoc' : 'things.removeConfirm', { name: thing.name }))) return;
    void act.run(async () => { await api.removeThing(thing.id); await onDone(); }, 'remove');
  };
  const from = f.purchasedAt || today();
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) void save(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('things.name')}><input className={inputCls} value={f.name} maxLength={200} autoFocus={!thing} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label={t('things.model')} hint={t('things.modelHint')}><input className={inputCls} value={f.model} maxLength={200} onChange={(e) => set({ model: e.target.value })} /></Field>
        <Field label={t('things.store')}><input className={inputCls} value={f.store} maxLength={200} onChange={(e) => set({ store: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('things.purchasedAt')}><input type="date" className={inputCls} value={f.purchasedAt} onChange={(e) => set({ purchasedAt: e.target.value })} /></Field>
          <Field label={t('things.price')}><input inputMode="decimal" className={`${inputCls} ltr`} value={f.price} onChange={(e) => set({ price: e.target.value })} /></Field>
        </div>
      </div>
      <div>
        <Field label={t('things.warrantyUntil')} className="max-w-56"><input type="date" className={inputCls} value={f.warrantyUntil} onChange={(e) => set({ warrantyUntil: e.target.value })} /></Field>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {t('things.warrantyQuick')}
          {[1, 2, 3, 5].map((y) => (
            <button key={y} type="button" onClick={() => set({ warrantyUntil: addYears(from, y) })}
              className="min-h-8 rounded-full bg-ground px-3 font-medium text-ink hover:bg-accent-tint">{t(y === 1 ? 'things.year1' : 'things.years', { n: y })}</button>
          ))}
          {f.warrantyUntil && <button type="button" onClick={() => set({ warrantyUntil: '' })} className="min-h-8 px-2 font-medium underline">{t('things.warrantyClear')}</button>}
        </div>
      </div>
      <Field label={t('things.notes')} hint={t('things.notesHint')}><textarea className={`${inputCls} min-h-20`} value={f.notes} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} /></Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={act.is('save')} disabled={!ok || act.busy}>{t('common.save')}</Button>
        <Button type="button" variant="secondary" disabled={act.busy} onClick={onCancel}>{t('common.cancel')}</Button>
        {thing && <Button type="button" variant="ghost" className="ms-auto text-alert-deep hover:bg-alert-tint" loading={act.is('remove')} disabled={act.busy} onClick={remove}><Icon name="trash" className="size-4" />{t('things.remove')}</Button>}
      </div>
      <ErrorText>{act.error}</ErrorText>
    </form>
  );
}
