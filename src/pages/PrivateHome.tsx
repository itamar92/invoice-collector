import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import type { Item, Policy, PrivateRescan, Thing } from '../api.js';
import { groupPolicies, inForce, PolicyChip, policyState } from './Insurance.js';
import { ScanPaper } from '../components/ScanPaper.js';
import { matchesThing, WarrantyChip, warrantyOf } from '../components/Things.js';
import { useUploadReceipt } from '../components/UploadReceipt.js';
import { AiThinking, Avatar, Button, Card, ErrorText, fmtDate, fmtMoney, Icon, inputCls, itemTitle, Loading, PageTitle, rowCls, useAction, useApp, useLoad } from '../components/ui.js';
import type { IconName } from '../components/ui.js';
import { t } from '../i18n/he.js';

const thingLink = (x: Thing) => `/private/things#thing-${x.id}`;

function ThingRow({ thing }: { thing: Thing }) {
  return (
    <li className={rowCls}>
      <Link to={thingLink(thing)} className="-mx-2 flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 hover:bg-ground">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-tint text-accent-deep"><Icon name="box" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{thing.name}{(thing.maker || thing.model) && <>{' '}<bdi className="font-normal text-muted">{[thing.maker, thing.model].filter(Boolean).join(' ')}</bdi></>}</span>
          <span className="block truncate text-[13px] text-muted">{[thing.store, thing.purchasedAt && fmtDate(thing.purchasedAt)].filter(Boolean).join(' · ')}</span>
        </span>
        {thing.space === 'business' && <span className="shrink-0 rounded-md bg-ground-deep px-1.5 py-0.5 text-xs font-medium">{t('things.fromBusiness')}</span>}
        <WarrantyChip thing={thing} />
      </Link>
    </li>
  );
}

function PolicyRow({ policy }: { policy: Policy }) {
  return (
    <li className={rowCls}>
      <Link to={`/private/insurance#policy-${policy.id}`} className="-mx-2 flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 hover:bg-ground">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-tint text-accent-deep"><Icon name="shield" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{policy.name}</span>
          <span className="block truncate text-[13px] text-muted">{[t(`ins.subject.${policy.subject}`), policy.insurer].filter(Boolean).join(' · ')}</span>
        </span>
        <PolicyChip policy={policy} />
      </Link>
    </li>
  );
}

function DocRow({ item }: { item: Item }) {
  return (
    <li className={rowCls}>
      <Link to={`/items/${encodeURIComponent(item.id)}`} className="-mx-2 flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 hover:bg-ground">
        <Avatar name={itemTitle(item)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{itemTitle(item)}</span>
          <span className="block truncate text-[13px] text-muted">{[item.fields?.category, fmtDate(item.fields?.issueDate ?? item.createdAt)].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="num shrink-0 text-sm font-medium">{fmtMoney(item.fields?.total, item.fields?.currency)}</span>
      </Link>
    </li>
  );
}

function Tile({ to, icon, n, label }: { to: string; icon: IconName; n?: ReactNode; label: string }) {
  return (
    <Link to={to} className="panel flex items-center gap-3 transition-transform hover:-translate-y-0.5">
      <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name={icon} /></span>
      {n === undefined ? <span className="font-semibold">{label}</span>
        : <span><span className="display block text-2xl leading-none">{n}</span><span className="text-sm text-muted">{label}</span></span>}
    </Link>
  );
}

/**
 * Looks through all the documents again for insurance papers and purchases. The AI then reads them in the
 * background; while it does, the lists here are refreshed every few seconds so the new cards show up.
 */
function useRescan(onProgress: () => Promise<unknown>) {
  const act = useAction();
  const [result, setResult] = useState<PrivateRescan | null>(null);
  const [pending, setPending] = useState(0);
  const [running, setRunning] = useState(false);
  // A rescan started earlier (another tab, a reload) is still going: follow it too.
  useEffect(() => { void api.rescanStatus().then((s) => { setRunning(s.running); setPending(s.pending); }).catch(() => {}); }, []);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      void api.rescanStatus().then(async (s) => {
        setPending(s.pending);
        await onProgress();
        if (!s.running) setRunning(false);
      }).catch(() => setRunning(false));
    }, 4000);
    return () => clearInterval(id);
  }, [running, onProgress]);
  const start = () => act.run(async () => {
    const r = await api.rescanPrivate();
    setResult(r); setPending(r.pending); setRunning(r.running);
    await onProgress();
  }, 'rescan');
  const message = running ? t('private.rescan.running', { n: pending })
    : result && !result.ai ? t('private.rescan.noAi', { p: result.policiesAdded, t: result.thingsAdded })
      : result ? t('private.rescan.done', { p: result.policiesAdded, t: result.thingsAdded }) : null;
  return { act, running, message, start };
}

/**
 * Handing in a private document: a file (PDF or photo) from the device, or a paper scanned with the camera a page at
 * a time. Either way it is filed on the private side, read right away, and the owner lands on it.
 */
function AddDocument() {
  const upload = useUploadReceipt('private');
  const navigate = useNavigate();
  const { refreshSummary } = useApp();
  const [scanning, setScanning] = useState(false);
  const [reading, setReading] = useState(false);
  return (
    <>
      {scanning ? (
        <ScanPaper title={t('scan.title')} saveLabel={t('scan.save')} onClose={() => setScanning(false)}
          onSave={async (paper) => {
            setReading(true);
            try {
              const r = await api.upload(paper.body, paper.name, { space: 'private', pages: paper.pages });
              await refreshSummary();
              navigate(`/items/${r.id}`, { state: { uploaded: r.duplicate ? 'duplicate' : 'new' } });
            } finally { setReading(false); }
          }} />
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={() => setScanning(true)} disabled={upload.busy}
            className="panel flex min-h-16 items-center gap-3 text-start transition-transform hover:-translate-y-0.5 disabled:opacity-60">
            <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="camera" /></span>
            <span><span className="block font-semibold">{t('private.add.scan')}</span><span className="block text-[13px] text-muted">{t('private.add.scanHint')}</span></span>
          </button>
          <button type="button" onClick={upload.pick} disabled={upload.busy}
            className="panel flex min-h-16 items-center gap-3 text-start transition-transform hover:-translate-y-0.5 disabled:opacity-60">
            <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="folder" /></span>
            <span><span className="block font-semibold">{t('private.add.file')}</span><span className="block text-[13px] text-muted">{t('private.add.fileHint')}</span></span>
          </button>
        </div>
      )}
      {(reading || upload.busy) && <AiThinking title={t('upload.busy')} hint={t('upload.busyHint')} />}
      <ErrorText>{upload.error}</ErrorText>
      {upload.input}
    </>
  );
}

/**
 * The private side's home: a place to find things, not a queue. Search first; then what needs a look
 * (a warranty about to end), then the latest purchases and documents.
 */
export default function PrivateHome() {
  const { settings } = useApp();
  const things = useLoad(() => api.things());
  const policies = useLoad(() => api.policies());
  const recent = useLoad(() => api.items({ space: 'private', filed: true, sort: 'date', dir: 'desc', limit: 5 }));
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const id = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(id); }, [text]);
  const searching = q.length >= 2;
  const found = useLoad(async () => (searching ? api.items({ space: 'private', q, hideClosed: true, limit: 20 }) : null), [q, searching]);
  const reloadLists = useCallback(() => Promise.all([things.reload(), policies.reload()]), [things.reload, policies.reload]);
  const rescan = useRescan(reloadLists);
  if (!settings?.settings.privateSpace) return <Navigate to="/attention" replace />;

  const all = things.data?.things ?? [];
  const soon = all.filter((x) => warrantyOf(x).kind === 'soon');
  // One per policy: the papers of the same policy number count once (their card's main paper).
  const allPolicies = groupPolicies(policies.data?.policies ?? []).map((g) => g.main);
  const renew = allPolicies.filter((p) => policyState(p).kind === 'renew');
  const policyHits = searching ? allPolicies.filter((p) => [p.name, p.insurer, p.policyNumber, p.notes, t(`ins.subject.${p.subject}`)].some((x) => x?.toLowerCase().includes(q.toLowerCase()))) : [];
  const hits = searching ? all.filter((x) => matchesThing(x, q)) : [];
  const docs = found.data?.items ?? [];

  return (
    <div className="space-y-4">
      <PageTitle actions={
        <Button variant="secondary" title={t('private.rescanHint')} loading={rescan.act.is('rescan') || rescan.running}
          disabled={rescan.act.busy || rescan.running} onClick={() => void rescan.start()}>
          <Icon name="refresh" className="size-4" />{t('private.rescan')}
        </Button>
      }>{t('private.home.title')}</PageTitle>
      <AddDocument />
      {rescan.message && <p role="status" className="rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-deep">{rescan.message}</p>}
      <ErrorText>{rescan.act.error}</ErrorText>
      <label className="relative block">
        <Icon name="search" className="pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 text-muted" />
        <input type="search" className={`${inputCls} min-h-14 rounded-2xl ps-12 text-base shadow-soft sm:text-base`} placeholder={t('private.home.search')}
          aria-label={t('common.search')} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <ErrorText>{things.error ?? policies.error ?? recent.error ?? found.error}</ErrorText>

      {searching ? (
        <>
          <Card title={t('private.home.foundThings', { n: hits.length })}>
            {hits.length === 0 ? <p className="py-3 text-sm text-muted">{t('private.home.noThings')}</p> : <ul>{hits.map((x) => <ThingRow key={x.id} thing={x} />)}</ul>}
          </Card>
          {policyHits.length > 0 && (
            <Card title={t('private.home.foundPolicies', { n: policyHits.length })}><ul>{policyHits.map((p) => <PolicyRow key={p.id} policy={p} />)}</ul></Card>
          )}
          <Card title={t('private.home.foundDocs', { n: docs.length })}>
            {found.loading && !found.data ? <Loading rows={2} /> : docs.length === 0 ? <p className="py-3 text-sm text-muted">{t('private.home.noDocs')}</p> : <ul>{docs.map((i) => <DocRow key={i.id} item={i} />)}</ul>}
          </Card>
        </>
      ) : (
        <>
          {renew.length > 0 && (
            <Card title={<span className="flex items-center gap-2"><Icon name="shield" className="text-warn-deep" />{t('private.home.renew')}</span>}>
              <ul>{renew.map((p) => <PolicyRow key={p.id} policy={p} />)}</ul>
            </Card>
          )}
          {soon.length > 0 && (
            <Card title={<span className="flex items-center gap-2"><Icon name="shield" className="text-warn-deep" />{t('private.home.soon')}</span>}>
              <ul>{soon.map((x) => <ThingRow key={x.id} thing={x} />)}</ul>
            </Card>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Tile to="/private/things" icon="box" n={things.data ? all.length : '·'} label={t('nav.things')} />
            <Tile to="/private/insurance" icon="shield" n={policies.data ? allPolicies.filter(inForce).length : '·'} label={t('private.home.policiesInForce')} />
            <div className="col-span-2 sm:col-span-1"><Tile to="/private/docs" icon="list" label={t('nav.privateDocs')} /></div>
          </div>
          <Card title={t('private.home.latestThings')} actions={all.length > 4 && <Link to="/private/things" className="text-sm font-semibold text-accent">{t('private.home.all')}</Link>}>
            {things.loading && !things.data ? <Loading rows={2} /> : all.length === 0
              ? <p className="py-3 text-sm text-muted">{t('things.empty')}</p>
              : <ul>{all.slice(0, 4).map((x) => <ThingRow key={x.id} thing={x} />)}</ul>}
          </Card>
          <Card title={t('private.home.latestDocs')} actions={<Link to="/private/docs" className="text-sm font-semibold text-accent">{t('private.home.all')}</Link>}>
            {recent.loading && !recent.data ? <Loading rows={2} /> : (recent.data?.items.length ?? 0) === 0
              ? <p className="py-3 text-sm text-muted">{t('private.home.noRecent')}</p>
              : <ul>{recent.data!.items.map((i) => <DocRow key={i.id} item={i} />)}</ul>}
          </Card>
        </>
      )}
    </div>
  );
}
