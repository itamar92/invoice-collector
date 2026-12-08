import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { matchesThing, ThingCard, ThingForm, warrantyOf } from '../components/Things.js';
import { Button, ErrorText, Icon, inputCls, Loading, PageTitle, useApp, useLoad } from '../components/ui.js';
import { t } from '../i18n/he.js';

type Filter = 'all' | 'covered' | 'unknown';
const FILTERS: Filter[] = ['all', 'covered', 'unknown'];

/** "My things": everything bought that is worth remembering, one card each, newest purchase first. */
export default function Things() {
  const { settings } = useApp();
  const { hash } = useLocation();
  const list = useLoad(() => api.things());
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState<string | null>(null);
  const things = list.data?.things ?? [];
  const tags = list.data?.tags ?? [];
  const usedTags = tags.filter((x) => things.some((th) => th.tags.includes(x)));
  const loaded = !!list.data;
  // A link from a document or the home page lands on its card.
  useEffect(() => { if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' }); }, [loaded, hash]);
  if (!settings?.settings.privateSpace) return <Navigate to="/attention" replace />;

  const shown = things.filter((x) => matchesThing(x, q)).filter((x) => !tag || x.tags.includes(tag)).filter((x) => {
    const w = warrantyOf(x).kind;
    return filter === 'all' || (filter === 'covered' ? w === 'active' || w === 'soon' : w === 'none');
  });
  const count = (f: Filter) => things.filter((x) => { const w = warrantyOf(x).kind; return f === 'all' || (f === 'covered' ? w === 'active' || w === 'soon' : w === 'none'); }).length;

  return (
    <div className="space-y-4">
      <PageTitle actions={!adding && <Button onClick={() => setAdding(true)}><Icon name="addHome" />{t('things.add')}</Button>}>{t('nav.things')}</PageTitle>
      <p className="text-sm text-muted">{t('things.intro')}</p>
      <ErrorText>{list.error}</ErrorText>
      {adding && <div className="panel"><h2 className="display mb-3 text-lg">{t('things.addTitle')}</h2><ThingForm tags={tags} onDone={async () => { setAdding(false); await list.reload(); }} onCancel={() => setAdding(false)} /></div>}
      {things.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
            <input type="search" className={`${inputCls} ps-10`} placeholder={t('things.search')} aria-label={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div role="group" className="flex gap-1.5">
            {FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
                className={`min-h-10 rounded-full px-3.5 text-sm font-medium transition-colors ${filter === f ? 'bg-accent text-white' : 'bg-white shadow-soft hover:bg-accent-tint'}`}>
                {t(`things.filter.${f}`)} <span className={filter === f ? 'opacity-80' : 'text-muted'}>{count(f)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {usedTags.length > 0 && (
        <div role="group" aria-label={t('things.tags')} className="flex flex-wrap gap-1.5">
          {usedTags.map((x) => (
            <button key={x} type="button" aria-pressed={tag === x} onClick={() => setTag(tag === x ? null : x)}
              className={`min-h-8 rounded-full px-3 text-xs font-semibold transition-colors ${tag === x ? 'bg-accent text-white' : 'bg-accent-tint text-accent-deep hover:bg-accent hover:text-white'}`}>
              #{x} <span className={tag === x ? 'opacity-80' : 'opacity-60'}>{things.filter((th) => th.tags.includes(x)).length}</span>
            </button>
          ))}
        </div>
      )}
      {list.loading && !loaded ? <Loading rows={3} /> : things.length === 0 ? (
        !adding && (
          <div className="panel space-y-2 py-8 text-center">
            <span aria-hidden="true" className="mx-auto grid size-14 place-items-center rounded-2xl bg-accent-tint text-accent-deep"><Icon name="box" /></span>
            <p className="display text-lg">{t('things.emptyTitle')}</p>
            <p className="mx-auto max-w-md text-sm text-muted">{t('things.empty')}</p>
          </div>
        )
      ) : shown.length === 0 ? <p className="py-8 text-center text-sm text-muted">{t('things.noMatch')}</p> : (
        <ul className="grid gap-3 sm:grid-cols-2">{shown.map((x) => <ThingCard key={x.id} thing={x} tags={tags} onChange={list.reload} onTag={setTag} />)}</ul>
      )}
    </div>
  );
}
