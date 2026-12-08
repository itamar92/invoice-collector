import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import type { InsuranceLeftover, InsuranceMail, Policy, PolicyFields, PolicySubject } from '../api.js';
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

/**
 * One card per policy: the papers that name the same policy number (the policy, its renewal, an endorsement, an
 * insurer's receipt) are gathered under it. The card shows the paper with the latest end date (else the fullest).
 */
export interface PolicyGroup { key: string; main: Policy; all: Policy[] }
/** A policy number as written on different papers: spaces, dashes and slashes, case and leading zeros aside. */
export const policyKey = (n: string | null): string | null => {
  const k = (n ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/^0+/, '');
  return k.length >= 4 ? k : null;
};
const filled = (p: Policy) => [p.insurer, p.startsAt, p.endsAt, p.premium, p.notes].filter((v) => v != null && v !== '').length;
function better(a: Policy, b: Policy): Policy {
  const ae = a.endsAt ?? '';
  const be = b.endsAt ?? '';
  if (ae !== be) return ae > be ? a : b;
  if (filled(a) !== filled(b)) return filled(a) > filled(b) ? a : b;
  return a.id > b.id ? a : b;
}
export function groupPolicies(policies: Policy[]): PolicyGroup[] {
  const byKey = new Map<string, Policy[]>();
  for (const p of policies) {
    const key = policyKey(p.policyNumber) ?? `id:${p.id}`;
    byKey.set(key, [...(byKey.get(key) ?? []), p]);
  }
  return [...byKey].map(([key, all]) => {
    const main = all.reduce(better);
    return { key, main, all: [main, ...all.filter((p) => p !== main).sort((a, b) => (b.endsAt ?? b.docDate ?? '').localeCompare(a.endsAt ?? a.docDate ?? ''))] };
  });
}

type Filter = PolicySubject | 'all' | 'renew';

/** Insurance: quick filters by type, then a card per policy, by subject, with the ones in force on top. */
export default function Insurance() {
  const { settings } = useApp();
  const { hash } = useLocation();
  const [params, setParams] = useSearchParams();
  const list = useLoad(() => api.policies());
  const [adding, setAdding] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const removing = useAction();
  const mail = useMailSearch(list.reload);
  const policies = list.data?.policies ?? [];
  const loaded = !!list.data;
  useEffect(() => { if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' }); }, [loaded, hash]);
  if (!settings?.settings.privateSpace) return <Navigate to="/attention" replace />;

  const cards = groupPolicies(policies);
  const counts = new Map<Filter, number>([['all', cards.length], ['renew', cards.filter((g) => policyState(g.main).kind === 'renew').length]]);
  for (const s of SUBJECTS) counts.set(s, cards.filter((g) => g.main.subject === s).length);
  const asked = (params.get('type') ?? 'all') as Filter;
  const filter: Filter = (counts.get(asked) ?? 0) > 0 ? asked : 'all';
  const setFilter = (f: Filter) => setParams(f === 'all' ? {} : { type: f }, { replace: true });
  const filters: Filter[] = ['all', ...SUBJECTS.filter((s) => (counts.get(s) ?? 0) > 0), ...((counts.get('renew') ?? 0) > 0 ? ['renew' as const] : [])];
  const shown = cards.filter((g) => filter === 'all' || (filter === 'renew' ? policyState(g.main).kind === 'renew' : g.main.subject === filter));
  const groups = SUBJECTS.map((s) => ({ subject: s, all: shown.filter((g) => g.main.subject === s) })).filter((g) => g.all.length > 0);

  const toggle = (key: string) => setPicked((was) => { const n = new Set(was); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const stopSelecting = () => { setSelecting(false); setPicked(new Set()); };
  const allShown = shown.length > 0 && shown.every((g) => picked.has(g.key));
  const removePicked = () => {
    if (!window.confirm(t('ins.removeManyConfirm', { n: picked.size }))) return;
    const ids = cards.filter((g) => picked.has(g.key)).flatMap((g) => g.all.map((p) => p.id));
    void removing.run(async () => { await api.removePolicies(ids); stopSelecting(); await list.reload(); }, 'remove');
  };

  return (
    <div className="space-y-4">
      <PageTitle actions={!adding && (
        <>
          <Button variant="secondary" title={t('ins.mail.hint')} loading={mail.act.is('mail') || mail.running} disabled={mail.act.busy || mail.running}
            onClick={() => void mail.start()}><Icon name="mail" className="size-4" />{t('ins.mail')}</Button>
          {cards.length > 0 && (
            <Button variant={selecting ? 'secondary' : 'ghost'} aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
              {!selecting && <Icon name="trash" className="size-4" />}{selecting ? t('ins.selectDone') : t('ins.select')}
            </Button>
          )}
          <Button onClick={() => setAdding(true)}><Icon name="addHome" />{t('ins.add')}</Button>
        </>
      )}>{t('nav.insurance')}</PageTitle>
      <p className="text-sm text-muted">{t('ins.intro')}</p>
      {mail.message && <p role="status" className="rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-deep">{mail.message}</p>}
      <ErrorText>{mail.error}</ErrorText>
      <ErrorText>{list.error}</ErrorText>
      <Leftovers onMoved={list.reload} />
      {filters.length > 2 && (
        <div role="group" aria-label={t('ins.filter')} className="flex flex-wrap gap-1.5">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
              className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-colors ${filter === f ? 'bg-accent text-white' : f === 'renew' ? 'bg-warn-tint text-warn-deep hover:bg-accent-tint' : 'bg-white shadow-soft hover:bg-accent-tint'}`}>
              {f !== 'all' && f !== 'renew' && <Icon name={SUBJECT_ICON[f]} className="size-4" />}
              {f === 'all' ? t('ins.filter.all') : f === 'renew' ? t('ins.filter.renew') : t(`ins.subject.${f}`)}
              <span className={filter === f ? 'opacity-80' : 'text-muted'}>{counts.get(f)}</span>
            </button>
          ))}
        </div>
      )}
      {adding && <div className="panel"><h2 className="display mb-3 text-lg">{t('ins.addTitle')}</h2><PolicyForm onDone={async () => { setAdding(false); await list.reload(); }} onCancel={() => setAdding(false)} /></div>}
      {list.loading && !loaded ? <Loading rows={3} /> : cards.length === 0 ? (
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
        const current = g.all.filter((c) => inForce(c.main));
        const past = g.all.filter((c) => !inForce(c.main));
        const row = (c: PolicyGroup) => <PolicyCard key={c.key} group={c} onChange={list.reload}
          selecting={selecting} picked={picked.has(c.key)} onPick={() => toggle(c.key)} />;
        return (
          <section key={g.subject} className="panel space-y-3">
            <h2 className="flex items-center gap-2.5">
              <span aria-hidden="true" className="grid size-10 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name={SUBJECT_ICON[g.subject]} /></span>
              <span className="display text-xl">{t(`ins.subject.${g.subject}`)}</span>
            </h2>
            {current.length === 0 && filter !== 'renew' && <p className="rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn-deep">{t('ins.noneInForce')}</p>}
            <ul className="space-y-2">{current.map(row)}</ul>
            {past.length > 0 && (
              <details className="rounded-xl bg-ground px-3 py-1" open={selecting || undefined}>
                <summary className="flex min-h-9 cursor-pointer items-center text-sm font-medium text-muted">{t('ins.past', { n: past.length })}</summary>
                <ul className="space-y-2 pb-2">{past.map(row)}</ul>
              </details>
            )}
          </section>
        );
      })}
      {selecting && (
        <div className="sticky bottom-24 z-10 flex flex-wrap items-center gap-3 rounded-2xl bg-white p-3 shadow-soft md:bottom-4">
          <span className="text-sm font-semibold">{t('ins.selected', { n: picked.size })}</span>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5" checked={allShown}
              onChange={() => setPicked((was) => { const n = new Set(was); for (const c of shown) { if (allShown) n.delete(c.key); else n.add(c.key); } return n; })} />
            {t('ins.selectAll')}
          </label>
          <Button variant="danger" className="ms-auto" disabled={picked.size === 0 || removing.busy} loading={removing.busy} onClick={removePicked}>
            <Icon name="trash" className="size-4" />{t('ins.removeSelected', { n: picked.size })}
          </Button>
          <ErrorText>{removing.error}</ErrorText>
        </div>
      )}
    </div>
  );
}

/** Insurance papers an earlier mail search put on the business side: listed, each can be left out, moved together. */
function Leftovers({ onMoved }: { onMoved: () => Promise<unknown> | void }) {
  const left = useLoad(() => api.insuranceLeftovers());
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const items: InsuranceLeftover[] = left.data?.items ?? [];
  const chosen = items.filter((i) => !skip.has(i.id));
  const move = () => act.run(async () => {
    const r = await api.moveInsuranceLeftovers(chosen.map((i) => i.id));
    setDone([t('ins.left.done', { n: r.moved }), r.sentBefore ? t('ins.left.sentNote', { n: r.sentBefore }) : '', r.failed ? t('ins.left.failed', { n: r.failed }) : ''].filter(Boolean).join(' '));
    setSkip(new Set());
    await Promise.all([left.reload(), onMoved()]);
  }, 'move');
  if (items.length === 0) return done ? <p role="status" className="rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-deep">{done}</p> : null;
  return (
    <section className="panel space-y-3 border border-warn-tint">
      <h2 className="display text-lg">{t('ins.left.title', { n: items.length })}</h2>
      <p className="text-sm text-muted">{t('ins.left.body')}</p>
      {done && <p role="status" className="rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-deep">{done}</p>}
      <details className="rounded-xl bg-ground px-3 py-1" open={items.length <= 8 || undefined}>
        <summary className="flex min-h-9 cursor-pointer items-center text-sm font-medium">{t('ins.left.list', { n: items.length })}</summary>
        <ul className="divide-y divide-line pb-1">
          {items.map((i) => (
            <li key={i.id} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5 shrink-0" checked={!skip.has(i.id)} aria-label={i.name}
                onChange={() => setSkip((was) => { const n = new Set(was); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n; })} />
              <Link to={`/items/${encodeURIComponent(i.id)}`} className="min-w-0 flex-1 truncate hover:underline">
                <bdi className="font-medium">{i.name}</bdi>{i.subject && <span className="text-muted"> · <bdi>{i.subject}</bdi></span>}
              </Link>
              {i.sent && <span className="shrink-0 rounded-md bg-warn-tint px-1.5 py-0.5 text-xs text-warn-deep">{t('ins.left.sent')}</span>}
              {i.filed && !i.sent && <span className="shrink-0 rounded-md bg-ground-deep px-1.5 py-0.5 text-xs">{t('ins.left.filed')}</span>}
              {i.date && <span className="num shrink-0 text-xs text-muted">{fmtDate(i.date)}</span>}
            </li>
          ))}
        </ul>
      </details>
      <Button loading={act.is('move')} disabled={chosen.length === 0 || act.busy} onClick={() => void move()}>
        <Icon name="home" className="size-4" />{t('ins.left.move', { n: chosen.length })}
      </Button>
      <ErrorText>{act.error ?? left.error}</ErrorText>
    </section>
  );
}

function PolicyCard({ group, onChange, selecting, picked, onPick }: {
  group: PolicyGroup; onChange: () => Promise<void> | void; selecting: boolean; picked: boolean; onPick: () => void;
}) {
  const { settings } = useApp();
  const p = group.main;
  const [editing, setEditing] = useState(false);
  const act = useAction();
  if (editing) return <li id={`policy-${p.id}`} className="rounded-2xl border border-line p-3"><PolicyForm policy={p} onDone={async () => { setEditing(false); await onChange(); }} onCancel={() => setEditing(false)} /></li>;
  const period = p.startsAt && p.endsAt ? `${fmtDate(p.startsAt)} – ${fmtDate(p.endsAt)}` : p.startsAt ? t('ins.from', { date: fmtDate(p.startsAt) }) : null;
  const facts: [string, string | null][] = [
    [t('ins.insurer'), p.insurer], [t('ins.policyNumber'), p.policyNumber], [t('ins.period'), period], [t('ins.premium'), premiumText(p)],
  ];
  const docs = group.all.filter((x) => x.itemId);
  const remove = () => {
    const ask = group.all.length > 1 ? t('ins.removeGroupConfirm', { name: p.name, n: group.all.length })
      : t(p.itemId ? 'ins.removeConfirmDoc' : 'ins.removeConfirm', { name: p.name });
    if (!window.confirm(ask)) return;
    void act.run(async () => { await api.removePolicies(group.all.map((x) => x.id)); await onChange(); }, 'remove');
  };
  return (
    <li className={`scroll-mt-20 space-y-2 rounded-2xl border p-3 transition-colors ${picked ? 'border-alert bg-alert-tint' : 'border-line'}`}>
      {/* Every paper of the card answers to its own anchor, so a reminder's link still lands here. */}
      {group.all.map((x) => <span key={x.id} id={`policy-${x.id}`} className="block scroll-mt-20" />)}
      <div className="flex flex-wrap items-center gap-2">
        {selecting && (
          <button type="button" aria-pressed={picked} aria-label={p.name} onClick={onPick}
            className={`grid size-9 shrink-0 place-items-center rounded-full border-2 ${picked ? 'border-alert bg-alert text-white' : 'border-line-strong bg-white'}`}>
            {picked && <Icon name="check" className="size-4" />}
          </button>
        )}
        <h3 className="min-w-0 flex-1 font-semibold">{p.name}</h3>
        <PolicyChip policy={p} />
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-medium"><bdi>{v}</bdi></dd></div>
        ))}
      </dl>
      {p.notes && <p className="whitespace-pre-line rounded-xl bg-ground px-3 py-2 text-sm">{p.notes}</p>}
      {group.all.some((x) => x.aiPending) && settings?.settings.ai.mode !== 'none' && <p className="text-xs text-muted">{t('ins.aiPending')}</p>}
      {docs.length > 1 && (
        <details className="rounded-xl bg-ground px-3 py-1">
          <summary className="flex min-h-9 cursor-pointer items-center text-sm font-medium">{t('ins.docs', { n: docs.length })}</summary>
          <ul className="divide-y divide-line pb-1">
            {docs.map((x) => {
              const when = x.startsAt && x.endsAt ? `${fmtDate(x.startsAt)} – ${fmtDate(x.endsAt)}` : x.docDate ? fmtDate(x.docDate) : null;
              return (
                <li key={x.id}>
                  <Link to={`/items/${encodeURIComponent(x.itemId!)}`} className="flex min-h-10 items-center gap-2 rounded-lg px-1 text-sm hover:bg-accent-tint">
                    <Icon name="list" className="size-4 shrink-0 text-accent" />
                    <span className="min-w-0 flex-1 truncate"><bdi>{x.docName ?? x.name}</bdi></span>
                    {when && <span className="num shrink-0 text-xs text-muted">{when}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {!selecting && (
        <div className="flex items-center justify-end gap-1">
          {docs.length === 1 && <Link to={`/items/${encodeURIComponent(docs[0]!.itemId!)}`} className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent hover:bg-accent-tint"><Icon name="list" className="size-4" />{t('ins.openDoc')}</Link>}
          <Button variant="ghost" className="min-h-9" onClick={() => setEditing(true)}><Icon name="pencil" className="size-4" />{t('things.edit')}</Button>
          <Button variant="ghost" className="min-h-9 text-alert-deep hover:bg-alert-tint" loading={act.is('remove')} disabled={act.busy} onClick={remove}>
            <Icon name="trash" className="size-4" />{t('ins.remove')}
          </Button>
        </div>
      )}
      <ErrorText>{act.error}</ErrorText>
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
