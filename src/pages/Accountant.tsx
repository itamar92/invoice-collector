import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import type { AccountantPackage, CurrencyTotal, Period } from '../api.js';
import {
  Button, Card, Dot, Empty, ErrorText, Flag, fmtDate, fmtMoney, hintCls, Icon, inputCls, Loading, Notice, PageTitle, rowCls, Spinner,
  TableWrap, td, th, useAction, useApp, useLoad,
} from '../components/ui.js';
import { t } from '../i18n/he.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const valid = (p: Period) => DATE_RE.test(p.from) && DATE_RE.test(p.to) && p.from <= p.to;
const monthFmt = new Intl.DateTimeFormat('he-IL', { month: 'long', timeZone: 'UTC' });
const dayFmt = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "ספטמבר–אוקטובר 2026", "2026" for a whole year, "5 בספטמבר 2026 – 20 באוקטובר 2026" when not whole months. */
export function periodText(p: Period): string {
  if (!valid(p)) return `${p.from} – ${p.to}`;
  const from = new Date(`${p.from}T00:00:00Z`);
  const to = new Date(`${p.to}T00:00:00Z`);
  const [fy, fm, ty, tm] = [from.getUTCFullYear(), from.getUTCMonth(), to.getUTCFullYear(), to.getUTCMonth()];
  const whole = from.getUTCDate() === 1 && new Date(to.getTime() + 86_400_000).getUTCDate() === 1;
  if (!whole) return `${dayFmt.format(from)} – ${dayFmt.format(to)}`;
  if (fy !== ty) return `${monthFmt.format(from)} ${fy} – ${monthFmt.format(to)} ${ty}`;
  if (fm === 0 && tm === 11) return String(fy);
  if (fm === tm) return `${monthFmt.format(from)} ${fy}`;
  return `${monthFmt.format(from)}–${monthFmt.format(to)} ${fy}`;
}
const totalsText = (totals: CurrencyTotal[]) => totals.map((x) => fmtMoney(x.total, x.currency)).join(' + ');
const folderName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Expenses for an accountant who works without Morning: pick a period, see what would go in, and make a package
 * (a cloud folder with the PDFs and an Excel summary). The owner sends the link; the app sends nothing by itself.
 */
export default function Accountant() {
  const { settings } = useApp();
  const acct = settings?.settings.accountant;
  const list = useLoad(() => api.accountant());
  const [period, setPeriod] = useState<Period | null>(null);
  const [custom, setCustom] = useState(false);
  const creating = useAction();
  const presets = list.data?.presets ?? [];
  const packages = list.data?.packages ?? [];
  const chosen = period ?? presets[0] ?? null;
  const ok = !!chosen && valid(chosen);
  const preview = useLoad(async () => (ok ? api.accountantPreview(chosen) : null), [chosen?.from, chosen?.to, ok]);

  // While a package is being filled, follow its progress.
  const running = packages.some((p) => p.running);
  const { setData } = list;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void api.accountant(true).then(setData).catch(() => { /* next round */ }); }, 2000);
    return () => clearInterval(timer);
  }, [running, setData]);

  const refresh = async () => { await Promise.all([list.reload(), preview.reload()]); };
  const create = () => creating.run(async () => { await api.createPackage(chosen!); await refresh(); });

  if (!acct?.enabled) {
    return (
      <div className="space-y-4">
        <PageTitle>{t('acct.title')}</PageTitle>
        <Notice>{t('acct.off')} <Link to="/settings/connections#accountant" className="font-semibold underline">{t('acct.offLink')}</Link></Notice>
      </div>
    );
  }

  const pv = preview.data;
  return (
    <div className="space-y-4">
      <PageTitle>{t('acct.title')}</PageTitle>
      <p className="text-sm text-muted">{t('acct.intro')}</p>
      <ErrorText>{list.error}</ErrorText>

      <Card title={t('acct.period')}>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => {
            const on = !custom && chosen?.from === p.from && chosen.to === p.to;
            return (
              <button key={p.key} type="button" aria-pressed={on} onClick={() => { setCustom(false); setPeriod({ from: p.from, to: p.to }); }}
                className={`min-h-10 rounded-full px-3.5 text-sm font-medium transition-colors ${on ? 'bg-accent text-white' : 'bg-ground hover:bg-accent-tint'}`}>
                {t(`acct.preset.${p.key}`)} <span className={on ? 'opacity-80' : 'text-muted'}>{periodText(p)}</span>
              </button>
            );
          })}
          <button type="button" aria-pressed={custom} onClick={() => { setCustom(true); if (chosen) setPeriod({ from: chosen.from, to: chosen.to }); }}
            className={`min-h-10 rounded-full px-3.5 text-sm font-medium transition-colors ${custom ? 'bg-accent text-white' : 'bg-ground hover:bg-accent-tint'}`}>
            {t('acct.custom')}
          </button>
        </div>
        {custom && chosen && (
          <div className="mt-3 grid max-w-md grid-cols-2 gap-3">
            <label className="text-sm font-medium">{t('acct.from')}
              <input type="date" className={`${inputCls} mt-1`} value={chosen.from} max={chosen.to} onChange={(e) => setPeriod({ ...chosen, from: e.target.value })} />
            </label>
            <label className="text-sm font-medium">{t('acct.to')}
              <input type="date" className={`${inputCls} mt-1`} value={chosen.to} min={chosen.from} onChange={(e) => setPeriod({ ...chosen, to: e.target.value })} />
            </label>
          </div>
        )}
      </Card>

      <Card title={t('acct.preview')}>
        <ErrorText>{preview.error}</ErrorText>
        {preview.loading && !pv ? <Loading rows={3} /> : pv && (
          <div className="space-y-3">
            {pv.pending > 0 && (
              <Notice tone="warn">{t('acct.pending', { n: pv.pending })} <Link to="/attention" className="font-semibold underline">{t('acct.pendingLink')}</Link></Notice>
            )}
            {pv.rows.length === 0 ? <Empty>{t('acct.empty')}</Empty> : (
              <>
                <p className="text-sm">
                  <span className="text-muted">{periodText(pv.period)}</span>{' · '}
                  <span className="font-semibold">{t('acct.count', { n: pv.rows.length })}</span>{' · '}
                  <span className="font-semibold">{t('acct.total', { total: totalsText(pv.totals) })}</span>
                </p>
                {pv.late > 0 && <Notice>{t('acct.late', { n: pv.late })}</Notice>}
                {!acct.link && <p className={hintCls}>{t('acct.noLink')}</p>}
                <div>
                  <Button loading={creating.busy} onClick={() => void create()}>
                    {!creating.busy && <Icon name="folder" />}{creating.busy ? t('acct.creating') : t('acct.create')}
                  </Button>
                </div>
                <ErrorText>{creating.error}</ErrorText>
                <TableWrap>
                  <table className="w-full text-sm">
                    <thead>
                      <tr>
                        <th className={th}>{t('acct.col.date')}</th><th className={th}>{t('acct.col.vendor')}</th>
                        <th className={`${th} hidden sm:table-cell`}>{t('acct.col.number')}</th>
                        <th className={`${th} hidden sm:table-cell`}>{t('acct.col.category')}</th>
                        <th className={`${th} text-end`}>{t('acct.col.total')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pv.rows.map((r) => (
                        <tr key={r.id}>
                          <td className={`${td} whitespace-nowrap tabular-nums`}>{fmtDate(r.date)}</td>
                          <td className={td}>
                            <Link to={`/items/${encodeURIComponent(r.id)}`} className="font-medium hover:underline">{r.vendor ?? r.fileName}</Link>
                            {r.late && <> <Flag>{t('acct.lateMark')}</Flag></>}
                          </td>
                          <td className={`${td} hidden sm:table-cell`}><bdi>{r.docNumber ?? ''}</bdi></td>
                          <td className={`${td} hidden text-muted sm:table-cell`}>{r.category ?? ''}</td>
                          <td className={`${td} whitespace-nowrap text-end tabular-nums`}>{fmtMoney(r.total, r.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              </>
            )}
          </div>
        )}
      </Card>

      <Card title={t('acct.history')}>
        {list.loading && !list.data ? <Loading rows={2} /> : packages.length === 0 ? <Empty>{t('acct.noPackages')}</Empty> : (
          <ul>{packages.map((p) => <PackageRow key={p.id} p={p} onChange={refresh} />)}</ul>
        )}
      </Card>
    </div>
  );
}

function PackageRow({ p, onChange }: { p: AccountantPackage; onChange: () => Promise<void> }) {
  const acct = useApp().settings!.settings.accountant;
  const act = useAction();
  const [copied, setCopied] = useState(false);
  const stopped = p.status === 'building' && !p.running;
  const progress = { done: p.uploaded, total: p.count };

  const message = [
    acct.name ? t('acct.msg.hello', { name: acct.name }) : t('acct.msg.helloNoName'),
    t('acct.msg.body', { label: periodText(p.period), n: p.count, total: totalsText(p.totals) }),
    p.late > 0 ? t('acct.msg.late', { n: p.late }) : '',
    t('acct.msg.where', { folder: folderName(p.folder) }),
    acct.link ? t('acct.msg.link', { link: acct.link }) : '',
  ].filter(Boolean).join('\n');
  const mailto = `mailto:${acct.email}?subject=${encodeURIComponent(t('acct.msg.subject', { label: periodText(p.period) }))}&body=${encodeURIComponent(message)}`;
  const copy = () => act.run(async () => { await navigator.clipboard.writeText(message); setCopied(true); setTimeout(() => setCopied(false), 2500); });
  const retry = () => act.run(async () => { await api.retryPackage(p.id); await onChange(); }, 'retry');
  const remove = () => {
    if (!window.confirm(t('acct.deleteConfirm', { label: periodText(p.period) }))) return;
    void act.run(async () => { await api.deletePackage(p.id); await onChange(); }, 'delete');
  };

  return (
    <li className={`${rowCls} space-y-1.5 py-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-semibold">{periodText(p.period)}</span>
        <span className="text-sm tabular-nums">{t('acct.count', { n: p.count })} · {totalsText(p.totals)}</span>
      </div>
      <p className="flex items-center gap-1.5 text-sm">
        {p.running ? <Spinner className="size-4" /> : <Dot className={p.status === 'ready' ? 'bg-ok' : 'bg-alert'} />}
        {p.running ? t('acct.status.building', progress)
          : stopped ? t('acct.status.stopped', progress)
            : t(p.status === 'ready' ? 'acct.status.ready' : 'acct.status.failed')}
      </p>
      {p.status === 'failed' && p.error && <ErrorText>{p.error}</ErrorText>}
      <p className={hintCls}>{t('acct.createdAt', { date: fmtDate(p.createdAt) })} · <bdi>{t('acct.folder', { folder: p.folder })}</bdi></p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {p.status === 'ready' && (
          <>
            <Button variant="secondary" onClick={() => void copy()}><Icon name="check" />{copied ? t('acct.copied') : t('acct.copy')}</Button>
            {acct.email && <a href={mailto} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-accent hover:bg-accent-tint"><Icon name="mail" />{t('acct.mail')}</a>}
            {acct.link && <a href={acct.link} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-accent hover:bg-accent-tint"><Icon name="out" />{t('acct.open')}</a>}
          </>
        )}
        {(p.status === 'failed' || stopped) && <Button loading={act.is('retry')} onClick={() => void retry()}>{t('acct.retry')}</Button>}
        {!p.running && <Button variant="ghost" loading={act.is('delete')} onClick={remove}><Icon name="trash" />{t('acct.delete')}</Button>}
      </div>
      <ErrorText>{act.error}</ErrorText>
    </li>
  );
}
