import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import type { InsuranceMail, Policy, PolicyFields, PolicySubject } from '../api.js';
import { Button, ErrorText, Field, fmtDate, fmtMoney, Icon, inputCls, Loading, PageTitle, useAction, useApp, useLoad } from '../components/ui.js';
import type { IconName } from '../components/ui.js';
import { t } from '../i18n/he.js';

const DAY = 86_400_000;
/** A policy counts as "up for renewal" in its last 45 days. */
export const RENEW_DAYS = 45;
export const SUBJECTS: PolicySubject[] = ['car', 'home', 'health', 'life', 'travel', 'business', 'other'];
const SUBJECT_ICON: Record<PolicySubject, IconName> = { car: 'send', home: 'home', health: 'check', life: 'shield', travel: 'out', business: 'vendor', other: 'folder' };
const today = () => new Date().toISOString().slice(0, 10);

export type PolicyState = { kind: 'open' } | { kind: 'active' | 'renew' | 'ended'; days: number };
/** In force (no end date = open-ended), up for renewal, or ended. */
export function policyState(p: Pick<Policy, 'endsAt'>, now = today()): PolicyState {
  if (!p.endsAt) return { kind: 'open' };
  const days = Math.round((Date.parse(p.endsAt) - Date.parse(now)) / DAY);
  return { kind: days < 0 ? 'ended' : days <= RENEW_DAYS ? 'renew' : 'active', days };
}
export const inForce = (p: Policy) => policyState(p).kind !== 'ended';

export function PolicyChip({ policy }: { policy: Policy }) {
  const s = policyState(policy);
  const cls = s.kind === 'renew' ? 'bg-warn-tint text-warn-deep' : s.kind === 'ended' ? 'bg-idle-tint text-muted' : 'bg-ok-tint text-accent-deep';
  const text = s.kind === 'open' ? t('ins.state.open')
    : s.kind === 'active' ? t('ins.state.active', { date: fmtDate(policy.endsAt) })
      : s.kind === 'renew' ? (s.days === 0 ? t('ins.state.today') : t('ins.state.renew', { n: s.days }))
        : t('ins.state.ended', { date: fmtDate(policy.endsAt) });
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}><Icon name="shield" className="size-4" />{text}</span>;
}

const premiumText = (p: Policy) => (p.premium == null ? null
  : `${fmtMoney(p.premium, p.currency)}${p.premiumPeriod ? ` ${t(`ins.per.${p.premiumPeriod}`)}` : ''}`);

/**
 * Looks through the mailbox for insurance papers (the ongoing collection leaves them out). It runs in the
 * background; while it does, the list is refreshed every few seconds so the new policies show up.
 */
function useMailSearch(onProgress: () => Promise<unknown> | void) {
  const act = useAction();
  const [state, setState] = useState<InsuranceMail | null>(null);
  const [asked, setAsked] = useState(false);
  // A search started earlier (another tab, a reload) is still going: follow it too.
  useEffect(() => { void api.insuranceMailStatus().then((s) => { if (s.running) setState(s); }).catch(() => {}); }, []);
  const running = !!state?.running;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      void api.insuranceMailStatus().then(async (s) => { setState(s); await onProgress(); }).catch(() => setState(null));
    }, 3000);
    return () => clearInterval(id);
  }, [running, onProgress]);
  const start = () => act.run(async () => { setAsked(true); setState(await api.insuranceMail()); }, 'mail');
  const r = state?.result;
  const message = !state ? null
    : state.running ? (r ? t('ins.mail.running', { n: r.added, of: Math.min(r.matched, 150) }) : t('ins.mail.searching'))
      : state.error ? null
        : asked && r ? (r.matched === 0 ? t('ins.mail.none') : t('ins.mail.done', { m: r.matched, n: r.added, p: state.policiesAdded })) : null;
  const error = act.error ?? (state?.error ? `${t('ins.mail.failed')} (${state.error})` : null);
  return { act, running, message, error, start };
}

/** Insurance: a card per subject with the policy in force on top and the older ones folded beneath. */
export default function Insurance() {
  const { settings } = useApp();
  const { hash } = useLocation();
  const list = useLoad(() => api.policies());
  const [adding, setAdding] = useState(false);
  const mail = useMailSearch(list.reload);
  const policies = list.data?.policies ?? [];
  const loaded = !!list.data;
  useEffect(() => { if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' }); }, [loaded, hash]);
  if (!settings?.settings.privateSpace) return <Navigate to="/attention" replace />;
  const groups = SUBJECTS.map((s) => ({ subject: s, all: policies.filter((p) => p.subject === s) })).filter((g) => g.all.length > 0);

  return (
    <div className="space-y-4">
      <PageTitle actions={!adding && (
        <>
          <Button variant="secondary" title={t('ins.mail.hint')} loading={mail.act.is('mail') || mail.running} disabled={mail.act.busy || mail.running}
            onClick={() => void mail.start()}><Icon name="mail" className="size-4" />{t('ins.mail')}</Button>
          <Button onClick={() => setAdding(true)}><Icon name="addHome" />{t('ins.add')}</Button>
        </>
      )}>{t('nav.insurance')}</PageTitle>
      <p className="text-sm text-muted">{t('ins.intro')}</p>
      {mail.message && <p role="status" className="rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-deep">{mail.message}</p>}
      <ErrorText>{mail.error}</ErrorText>
      <ErrorText>{list.error}</ErrorText>
      {adding && <div className="panel"><h2 className="display mb-3 text-lg">{t('ins.addTitle')}</h2><PolicyForm onDone={async () => { setAdding(false); await list.reload(); }} onCancel={() => setAdding(false)} /></div>}
      {list.loading && !loaded ? <Loading rows={3} /> : groups.length === 0 ? (
        !adding && (
          <div className="panel space-y-2 py-8 text-center">
            <span aria-hidden="true" className="mx-auto grid size-14 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="shield" /></span>
            <p className="display text-lg">{t('ins.emptyTitle')}</p>
            <p className="mx-auto max-w-md text-sm text-muted">{t('ins.empty')}</p>
            <div className="pt-2">
              <Button loading={mail.act.is('mail') || mail.running} disabled={mail.act.busy || mail.running} onClick={() => void mail.start()}>
                <Icon name="mail" className="size-4" />{t('ins.mail')}
              </Button>
            </div>
          </div>
        )
      ) : groups.map((g) => {
        const current = g.all.filter(inForce);
        const past = g.all.filter((p) => !inForce(p));
        return (
          <section key={g.subject} className="panel space-y-3">
            <h2 className="flex items-center gap-2.5">
              <span aria-hidden="true" className="grid size-10 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name={SUBJECT_ICON[g.subject]} /></span>
              <span className="display text-xl">{t(`ins.subject.${g.subject}`)}</span>
            </h2>
            {current.length === 0 && <p className="rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn-deep">{t('ins.noneInForce')}</p>}
            <ul className="space-y-2">{current.map((p) => <PolicyRow key={p.id} policy={p} onChange={list.reload} />)}</ul>
            {past.length > 0 && (
              <details className="rounded-xl bg-ground px-3 py-1">
                <summary className="flex min-h-9 cursor-pointer items-center text-sm font-medium text-muted">{t('ins.past', { n: past.length })}</summary>
                <ul className="space-y-2 pb-2">{past.map((p) => <PolicyRow key={p.id} policy={p} onChange={list.reload} />)}</ul>
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}

function PolicyRow({ policy: p, onChange }: { policy: Policy; onChange: () => Promise<void> | void }) {
  const { settings } = useApp();
  const [editing, setEditing] = useState(false);
  if (editing) return <li id={`policy-${p.id}`} className="rounded-2xl border border-line p-3"><PolicyForm policy={p} onDone={async () => { setEditing(false); await onChange(); }} onCancel={() => setEditing(false)} /></li>;
  const period = p.startsAt && p.endsAt ? `${fmtDate(p.startsAt)} – ${fmtDate(p.endsAt)}` : p.startsAt ? t('ins.from', { date: fmtDate(p.startsAt) }) : null;
  const facts: [string, string | null][] = [
    [t('ins.insurer'), p.insurer], [t('ins.policyNumber'), p.policyNumber], [t('ins.period'), period], [t('ins.premium'), premiumText(p)],
  ];
  return (
    <li id={`policy-${p.id}`} className="scroll-mt-20 space-y-2 rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 font-semibold">{p.name}</h3>
        <PolicyChip policy={p} />
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-medium"><bdi>{v}</bdi></dd></div>
        ))}
      </dl>
      {p.notes && <p className="whitespace-pre-line rounded-xl bg-ground px-3 py-2 text-sm">{p.notes}</p>}
      {p.aiPending && settings?.settings.ai.mode !== 'none' && <p className="text-xs text-muted">{t('ins.aiPending')}</p>}
      <div className="flex items-center justify-end gap-1">
        {p.itemId && <Link to={`/items/${encodeURIComponent(p.itemId)}`} className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent hover:bg-accent-tint"><Icon name="list" className="size-4" />{t('ins.openDoc')}</Link>}
        <Button variant="ghost" className="min-h-9" onClick={() => setEditing(true)}><Icon name="pencil" className="size-4" />{t('things.edit')}</Button>
      </div>
    </li>
  );
}

const yearAfter = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return new Date(d.getTime() - DAY).toISOString().slice(0, 10);
};

function PolicyForm({ policy, onDone, onCancel }: { policy?: Policy; onDone: () => Promise<void> | void; onCancel: () => void }) {
  const { settings } = useApp();
  const [f, setF] = useState({
    subject: policy?.subject ?? ('car' as PolicySubject), name: policy?.name ?? '', insurer: policy?.insurer ?? '', policyNumber: policy?.policyNumber ?? '',
    startsAt: policy?.startsAt ?? '', endsAt: policy?.endsAt ?? '', premium: policy?.premium != null ? String(policy.premium) : '',
    premiumPeriod: policy?.premiumPeriod ?? ('year' as 'year' | 'month'), notes: policy?.notes ?? '',
  });
  const act = useAction();
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const premium = f.premium.trim() === '' ? null : Number(f.premium);
  const badDates = !!f.startsAt && !!f.endsAt && f.startsAt > f.endsAt;
  const name = f.name.trim() || t(`ins.subject.${f.subject}`);
  const ok = !badDates && (premium === null || (Number.isFinite(premium) && premium >= 0));
  const save = () => act.run(async () => {
    const fields: PolicyFields = {
      subject: f.subject, name, insurer: f.insurer.trim() || null, policyNumber: f.policyNumber.trim() || null,
      startsAt: f.startsAt || null, endsAt: f.endsAt || null, premium, premiumPeriod: premium === null ? null : f.premiumPeriod,
      currency: premium === null ? null : policy?.currency ?? settings!.settings.currency, notes: f.notes.trim() || null,
    };
    if (policy) await api.savePolicy(policy.id, fields); else await api.addPolicy(fields);
    await onDone();
  }, 'save');
  const remove = () => {
    if (!policy || !window.confirm(t(policy.itemId ? 'ins.removeConfirmDoc' : 'ins.removeConfirm', { name: policy.name }))) return;
    void act.run(async () => { await api.removePolicy(policy.id); await onDone(); }, 'remove');
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) void save(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('ins.subject')}>
          <select className={inputCls} value={f.subject} onChange={(e) => set({ subject: e.target.value as PolicySubject })}>
            {SUBJECTS.map((s) => <option key={s} value={s}>{t(`ins.subject.${s}`)}</option>)}
          </select>
        </Field>
        <Field label={t('ins.name')} hint={t('ins.nameHint')}><input className={inputCls} value={f.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label={t('ins.insurer')}><input className={inputCls} value={f.insurer} maxLength={200} onChange={(e) => set({ insurer: e.target.value })} /></Field>
        <Field label={t('ins.policyNumber')}><input className={`${inputCls} ltr`} value={f.policyNumber} maxLength={60} onChange={(e) => set({ policyNumber: e.target.value })} /></Field>
        <Field label={t('ins.startsAt')}><input type="date" className={inputCls} value={f.startsAt} onChange={(e) => set({ startsAt: e.target.value })} /></Field>
        <div>
          <Field label={t('ins.endsAt')}><input type="date" className={inputCls} value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></Field>
          {f.startsAt && <button type="button" onClick={() => set({ endsAt: yearAfter(f.startsAt) })} className="mt-1.5 min-h-8 rounded-full bg-ground px-3 text-xs font-medium hover:bg-accent-tint">{t('ins.oneYear')}</button>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('ins.premium')}><input inputMode="decimal" className={`${inputCls} ltr`} value={f.premium} onChange={(e) => set({ premium: e.target.value })} /></Field>
          <Field label={t('ins.premiumPeriod')}>
            <select className={inputCls} value={f.premiumPeriod} onChange={(e) => set({ premiumPeriod: e.target.value as 'year' | 'month' })}>
              <option value="year">{t('ins.per.year')}</option><option value="month">{t('ins.per.month')}</option>
            </select>
          </Field>
        </div>
      </div>
      <Field label={t('things.notes')} hint={t('ins.notesHint')}><textarea className={`${inputCls} min-h-20`} value={f.notes} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} /></Field>
      {badDates && <ErrorText>{t('ins.badDates')}</ErrorText>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={act.is('save')} disabled={!ok || act.busy}>{t('common.save')}</Button>
        <Button type="button" variant="secondary" disabled={act.busy} onClick={onCancel}>{t('common.cancel')}</Button>
        {policy && <Button type="button" variant="ghost" className="ms-auto text-alert-deep hover:bg-alert-tint" loading={act.is('remove')} disabled={act.busy} onClick={remove}><Icon name="trash" className="size-4" />{t('things.remove')}</Button>}
      </div>
      <ErrorText>{act.error}</ErrorText>
    </form>
  );
}
