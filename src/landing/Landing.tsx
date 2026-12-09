/**
 * The public front page: what the app does, shown with scripted replays of its real screens, and the real app
 * itself running on demo data (/demo, no login). Signed-out visitors land here; the login is one tap away.
 */
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/ui.js';
import type { IconName } from '../components/ui.js';
import { t } from '../i18n/he.js';
import type { MessageKey } from '../i18n/he.js';
import { Brand } from '../Layout.js';
import { CountUp, Reveal, useInView } from './motion.js';
import { AccountantScene, DashScene, HeroScene, PaperScene, PrivateScene, QueueScene, RecipeScene } from './scenes.js';
import './landing.css';

/** A full page load: the demo is its own app instance (its own router base and in-browser data). */
function DemoLink({ to = '', children, className = '' }: { to?: string; children: ReactNode; className?: string }) {
  return <a href={`/demo${to}`} className={className}>{children}</a>;
}

const primary = 'inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-accent px-6 text-base font-semibold text-white shadow-[0_10px_24px_-10px_rgb(31_122_85/0.7)] transition hover:-translate-y-0.5 hover:bg-accent-deep active:scale-[.98]';
const secondary = 'inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-white px-6 text-base font-semibold text-ink ring-1 ring-line-strong transition hover:-translate-y-0.5 hover:bg-ground-deep active:scale-[.98]';

function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 12);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return (
    <header className={`sticky top-0 z-40 transition-all duration-300 ${scrolled ? 'bg-ground/85 shadow-[0_1px_0_var(--color-line)] backdrop-blur-md' : ''}`}>
      <nav className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Brand />
        <div className="hidden items-center gap-5 text-sm font-medium text-muted md:flex">
          <a href="#how" className="hover:text-ink">{t('landing.nav.how')}</a>
          <a href="#features" className="hover:text-ink">{t('landing.nav.features')}</a>
          <a href="#live" className="hover:text-ink">{t('landing.nav.live')}</a>
        </div>
        <div className="ms-auto flex items-center gap-2">
          <Link to="/login" className="hidden min-h-10 items-center rounded-xl px-3 text-sm font-semibold text-accent hover:bg-accent-tint sm:inline-flex">{t('landing.nav.login')}</Link>
          <DemoLink className="inline-flex min-h-10 items-center rounded-xl bg-accent px-4 text-sm font-semibold text-white hover:bg-accent-deep">{t('landing.cta.demo')}</DemoLink>
        </div>
      </nav>
    </header>
  );
}

function Hero() {
  const words1 = t('landing.hero.title1').split(' ');
  return (
    <section className="relative">
      <div className="lp-blob -top-24 start-[-10%] size-[420px] bg-accent-tint" />
      <div className="lp-blob top-40 end-[-8%] size-[380px] bg-lilac-tint" style={{ animationDelay: '-6s' }} />
      <div className="lp-blob bottom-0 start-[35%] size-[300px] bg-warn-tint" style={{ animationDelay: '-11s' }} />
      <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 pb-20 pt-10 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:pt-16">
        <div>
          <Reveal><span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold text-accent-deep shadow-soft"><span className="size-1.5 rounded-full bg-ok" />{t('landing.hero.kicker')}</span></Reveal>
          <h1 className="display mt-5 text-[2.75rem] leading-[1.05] sm:text-6xl lg:text-[4.25rem]">
            {words1.map((w, i) => <span key={i} className="lp-word" style={{ '--d': `${120 + i * 110}ms` } as CSSProperties}>{w}&nbsp;</span>)}
            <br />
            <span className="lp-word text-accent" style={{ '--d': '420ms' } as CSSProperties}><span className="lp-under">{t('landing.hero.title2')}</span></span>
          </h1>
          <Reveal delay={500}><p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">{t('landing.hero.sub')}</p></Reveal>
          <Reveal delay={650}>
            <div className="mt-8 flex flex-wrap gap-3">
              <DemoLink className={primary}>{t('landing.cta.demo')}<Icon name="back" className="size-5 rotate-180" /></DemoLink>
              <Link to="/login" className={secondary}>{t('landing.cta.join')}</Link>
            </div>
            <div className="mt-5 flex items-center gap-2 text-xs text-muted"><Icon name="shield" className="size-4 text-accent" />{t('landing.hero.trust')}</div>
          </Reveal>
        </div>
        <Reveal delay={300}><HeroScene /></Reveal>
      </div>
    </section>
  );
}

const TICKER: [string, IconName][] = [
  ['Gmail', 'mail'], ['Dropbox', 'folder'], ['Google Drive', 'folder'], ['Morning', 'send'], ['Telegram', 'send'],
  ['Claude', 'search'], ['GPT', 'search'], ['Gemini', 'search'], ['Excel', 'list'], ['התראות לטלפון', 'bell'], ['מצלמה', 'camera'],
];
function Ticker() {
  const row = [...TICKER, ...TICKER];
  return (
    <div className="mq border-y border-line bg-white/60 py-4" dir="ltr" aria-hidden="true">
      <div className="mq-track gap-3">
        {row.map(([name, icon], i) => (
          <span key={i} className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink shadow-soft">
            <Icon name={icon} className="size-4 text-accent" />{name}
          </span>
        ))}
      </div>
    </div>
  );
}

function How() {
  const steps: { n: string; title: MessageKey; body: MessageKey; icon: IconName }[] = [
    { n: '1', title: 'landing.how.1.title', body: 'landing.how.1.body', icon: 'mail' },
    { n: '2', title: 'landing.how.2.title', body: 'landing.how.2.body', icon: 'pencil' },
    { n: '3', title: 'landing.how.3.title', body: 'landing.how.3.body', icon: 'check' },
  ];
  const [ref, inView] = useInView<HTMLOListElement>(0.3);
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-24 sm:px-6">
      <Reveal><h2 className="display max-w-2xl text-4xl sm:text-5xl">{t('landing.how.title')}</h2></Reveal>
      <ol ref={ref} className="relative mt-12 grid gap-5 md:grid-cols-3">
        <div className="absolute inset-x-[16%] top-9 hidden h-0.5 overflow-hidden rounded bg-line md:block" aria-hidden="true">
          <div className="h-full origin-right bg-accent transition-transform duration-[1600ms] ease-out" style={{ transform: `scaleX(${inView ? 1 : 0})` }} />
        </div>
        {steps.map((s, i) => (
          <Reveal key={s.n} as="li" delay={i * 180} className="relative">
            <div className="panel h-full !p-6">
              <span className="relative z-10 grid size-12 place-items-center rounded-2xl bg-accent text-white shadow-[0_8px_18px_-8px_rgb(31_122_85/0.8)]"><Icon name={s.icon} className="size-6" /></span>
              <h3 className="display mt-5 text-xl">{t(s.title)}</h3>
              <p className="mt-2 leading-relaxed text-muted">{t(s.body)}</p>
            </div>
          </Reveal>
        ))}
      </ol>
    </section>
  );
}

/** The starter recipes in recipes/il (each vendor's display name in vendors.json). */
const SUPPLIERS = [
  'חברת החשמל', 'פרטנר', 'הוט מובייל', 'אני מובייל', 'כביש 6', 'טן חברה לדלק', 'מנטה (דלק)', 'קרפור', 'אקו"ם',
  'עיריית הוד השרון', 'Cloudflare', 'Meta', 'Morning', 'היכל התרבות', 'לייב פליי', 'גינזבורג מוסיקה', 'צמיגי שבתאי',
  'מוסך אור הברק', 'באג',
];
const FIRST_RUN: MessageKey[] = ['landing.vendors.step1', 'landing.vendors.step2', 'landing.vendors.step3', 'landing.vendors.step4'];

function Suppliers() {
  const [ref, inView] = useInView<HTMLDivElement>(0.25);
  return (
    <section className="mx-auto max-w-6xl px-4 pb-10 sm:px-6">
      <div ref={ref} className="panel grid gap-10 !p-6 sm:!p-10 lg:grid-cols-[1fr_1.15fr]">
        <div>
          <div className="text-sm font-bold text-accent">{t('landing.vendors.kicker')}</div>
          <h2 className="display mt-2 text-3xl sm:text-4xl">{t('landing.vendors.title')}</h2>
          <p className="mt-4 text-lg leading-relaxed text-muted">{t('landing.vendors.body')}</p>
          <div className="mt-6 flex items-baseline gap-2">
            <span className="display text-5xl text-accent"><CountUp to={SUPPLIERS.length} on={inView} ms={1600} /></span>
            <span className="font-semibold text-muted">{t('landing.vendors.ready')}</span>
          </div>
          <ol className="mt-6 space-y-2">
            {FIRST_RUN.map((k, i) => (
              <li key={k} className={`rv flex items-center gap-3 ${inView ? 'in' : ''}`} style={{ '--d': `${400 + i * 350}ms` } as CSSProperties}>
                <span className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${i === 2 ? 'bg-warn-tint text-warn-deep' : 'bg-accent-tint text-accent-deep'}`}>{i + 1}</span>
                <span className="font-semibold">{t(k)}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="flex flex-wrap content-center gap-2">
          {SUPPLIERS.map((name, i) => (
            <span key={name} className={`rv inline-flex items-center gap-1.5 rounded-xl bg-ground px-3 py-2 text-sm font-semibold ${inView ? 'in' : ''}`} style={{ '--d': `${i * 55}ms` } as CSSProperties}>
              <Icon name="check" className="size-4 text-ok" />{name}
            </span>
          ))}
          <span className={`rv inline-flex items-center gap-1.5 rounded-xl border-2 border-dashed border-warn px-3 py-2 text-sm font-semibold text-warn-deep ${inView ? 'in' : ''}`} style={{ '--d': `${SUPPLIERS.length * 55 + 200}ms` } as CSSProperties}>
            <Icon name="pencil" className="size-4" />{t('landing.vendors.new')}
          </span>
        </div>
      </div>
    </section>
  );
}

/** One feature: words on one side, its moving picture on the other. */
function Feature({ kicker, title, body, demo, scene, flip, tone = 'accent' }: {
  kicker: MessageKey; title: MessageKey; body: MessageKey; demo: string; scene: ReactNode; flip?: boolean; tone?: 'accent' | 'private';
}) {
  const color = tone === 'private' ? 'text-[#7a3f98]' : 'text-accent';
  return (
    <div className="grid items-center gap-10 py-14 lg:grid-cols-2 lg:gap-16">
      <Reveal className={flip ? 'lg:order-2' : ''}>
        <div className={`text-sm font-bold ${color}`}>{t(kicker)}</div>
        <h3 className="display mt-2 text-3xl sm:text-4xl">{t(title)}</h3>
        <p className="mt-4 max-w-lg text-lg leading-relaxed text-muted">{t(body)}</p>
        <DemoLink to={demo} className={`group mt-6 inline-flex min-h-10 items-center gap-2 font-semibold ${color}`}>
          {t('landing.cta.see')}<Icon name="back" className="size-5 rotate-180 transition-transform group-hover:-translate-x-1" />
        </DemoLink>
      </Reveal>
      <Reveal delay={150} className={flip ? 'lg:order-1' : ''}>{scene}</Reveal>
    </div>
  );
}

const LIVE_TABS: { key: MessageKey; path: string }[] = [
  { key: 'landing.live.tab.attention', path: '/attention' }, { key: 'landing.live.tab.invoices', path: '/invoices' },
  { key: 'landing.live.tab.dashboard', path: '/dashboard' }, { key: 'landing.live.tab.insurance', path: '/private/insurance' },
];

function Live() {
  const [tab, setTab] = useState(0);
  const [ref, inView] = useInView<HTMLDivElement>(0.05);
  const [load, setLoad] = useState(false);
  useEffect(() => { if (inView) setLoad(true); }, [inView]);
  return (
    <section id="live" className="scroll-mt-16 bg-accent-deep py-24 text-white">
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-[1fr_auto]">
        <Reveal>
          <div className="text-sm font-bold text-accent-tint">{t('landing.live.kicker')}</div>
          <h2 className="display mt-2 text-4xl sm:text-5xl">{t('landing.live.title')}</h2>
          <p className="mt-4 max-w-lg text-lg leading-relaxed text-white/80">{t('landing.live.body')}</p>
          <div className="mt-8 flex flex-wrap gap-2" role="tablist">
            {LIVE_TABS.map((x, i) => (
              <button key={x.path} type="button" role="tab" aria-selected={tab === i} onClick={() => setTab(i)}
                className={`min-h-10 rounded-xl px-4 text-sm font-semibold transition ${tab === i ? 'bg-white text-accent-deep' : 'bg-white/10 text-white hover:bg-white/20'}`}>{t(x.key)}</button>
            ))}
          </div>
          <DemoLink to={LIVE_TABS[tab]!.path} className="mt-6 inline-flex min-h-10 items-center gap-2 font-semibold text-accent-tint hover:text-white">
            {t('landing.live.full')}<Icon name="out" className="size-4" />
          </DemoLink>
        </Reveal>
        <div ref={ref} className="tilt mx-auto lg:[transform:perspective(1400px)_rotateY(8deg)] lg:hover:[transform:none]">
          <div className="phone w-[340px]">
            <div className="phone-screen h-[680px]">
              {load
                ? <iframe key={tab} title={t('landing.nav.live')} src={`/demo${LIVE_TABS[tab]!.path}`} className="h-full w-full border-0 bg-ground" />
                : <div className="skeleton h-full w-full" />}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const TRUST: { icon: IconName; n: 1 | 2 | 3 | 4 | 5 | 6 }[] = [
  { icon: 'home', n: 1 }, { icon: 'shield', n: 2 }, { icon: 'check', n: 3 }, { icon: 'vendor', n: 4 }, { icon: 'bell', n: 5 }, { icon: 'settings', n: 6 },
];
function Trust() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
      <Reveal><h2 className="display text-4xl sm:text-5xl">{t('landing.trust.title')}</h2></Reveal>
      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {TRUST.map((x, i) => (
          <Reveal key={x.n} delay={(i % 3) * 120}>
            <div className="group panel h-full !p-6 transition duration-300 hover:-translate-y-1 hover:shadow-[0_20px_40px_-20px_rgb(70_35_45/0.3)]">
              <span className="grid size-11 place-items-center rounded-2xl bg-accent-tint text-accent-deep transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110"><Icon name={x.icon} className="size-5" /></span>
              <h3 className="display mt-4 text-lg">{t(`landing.trust.${x.n}.title`)}</h3>
              <p className="mt-1.5 leading-relaxed text-muted">{t(`landing.trust.${x.n}.body`)}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

function Final() {
  return (
    <section className="px-4 pb-16 sm:px-6">
      <Reveal>
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-[2rem] bg-ink px-6 py-16 text-center text-white sm:px-12">
          <div className="lp-blob -top-20 start-10 size-72 bg-accent opacity-40" />
          <div className="lp-blob -bottom-24 end-10 size-72 bg-lilac-deep opacity-40" style={{ animationDelay: '-7s' }} />
          <div className="relative">
            <h2 className="display mx-auto max-w-3xl text-3xl sm:text-5xl">{t('landing.final.title')}</h2>
            <p className="mt-4 text-lg text-white/75">{t('landing.final.body')}</p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <DemoLink className={primary}>{t('landing.cta.demo')}<Icon name="back" className="size-5 rotate-180" /></DemoLink>
              <Link to="/login" className="inline-flex min-h-12 items-center rounded-2xl px-6 font-semibold text-white ring-1 ring-white/30 hover:bg-white/10">{t('landing.cta.join')}</Link>
            </div>
          </div>
        </div>
      </Reveal>
      <footer className="mx-auto mt-10 flex max-w-6xl flex-wrap items-center justify-between gap-4 text-sm text-muted">
        <Brand className="opacity-80" />
        <div className="flex gap-4"><Link to="/privacy" className="hover:text-ink">{t('landing.footer.privacy')}</Link><Link to="/terms" className="hover:text-ink">{t('landing.footer.terms')}</Link></div>
      </footer>
    </section>
  );
}

export default function Landing() {
  useEffect(() => { document.documentElement.removeAttribute('data-side'); }, []);
  return (
    <div className="lp min-h-dvh">
      <Nav />
      <Hero />
      <Ticker />
      <How />
      <Suppliers />
      <section id="features" className="mx-auto max-w-6xl scroll-mt-16 px-4 sm:px-6">
        <Feature kicker="landing.queue.kicker" title="landing.queue.title" body="landing.queue.body" demo="/attention" scene={<QueueScene />} />
        <Feature flip kicker="landing.paper.kicker" title="landing.paper.title" body="landing.paper.body" demo="/invoices" scene={<PaperScene />} />
        <Feature kicker="landing.recipe.kicker" title="landing.recipe.title" body="landing.recipe.body" demo="/vendors" scene={<RecipeScene />} />
        <Feature flip kicker="landing.dash.kicker" title="landing.dash.title" body="landing.dash.body" demo="/dashboard" scene={<DashScene />} />
        <Feature tone="private" kicker="landing.private.kicker" title="landing.private.title" body="landing.private.body" demo="/private/insurance" scene={<PrivateScene />} />
        <Feature flip kicker="landing.acct.kicker" title="landing.acct.title" body="landing.acct.body" demo="/accountant" scene={<AccountantScene />} />
      </section>
      <Live />
      <Trust />
      <Final />
    </div>
  );
}
