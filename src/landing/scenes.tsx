/**
 * The landing page's moving pictures: small, scripted replays of the real app at work. Each loops while on
 * screen and rests on its most telling frame under reduced motion. The names and amounts are invented.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Avatar, Icon } from '../components/ui.js';
import type { IconName } from '../components/ui.js';
import { t } from '../i18n/he.js';
import type { MessageKey } from '../i18n/he.js';
import { CountUp, Typed, useInView, useSteps } from './motion.js';

const css = (v: Record<string, string | number>) => v as CSSProperties;

/** A rounded app window with a title row. */
function Window({ children, label, className = '' }: { children: ReactNode; label?: ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-[1.5rem] bg-white shadow-[0_30px_70px_-25px_rgb(70_35_45/0.35)] ring-1 ring-line ${className}`}>
      <div className="flex items-center gap-2 border-b border-line bg-ground/60 px-4 py-2.5">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="size-2.5 rounded-full bg-alert/70" /><span className="size-2.5 rounded-full bg-warn/80" /><span className="size-2.5 rounded-full bg-ok/70" />
        </span>
        <span className="display ms-1 text-sm text-muted">{t('app.name')}</span>
        {label && <span className="ms-auto">{label}</span>}
      </div>
      {children}
    </div>
  );
}

// ---------- hero: an email becomes a filed, sent expense ----------

const HERO_STEPS = [2000, 3200, 2200, 2600];
const HERO_LABELS: MessageKey[] = ['landing.scene.inbox', 'landing.scene.reading', 'landing.scene.filing', 'landing.scene.sent'];
const FLOW: { key: MessageKey; icon: IconName }[] = [
  { key: 'landing.flow.gmail', icon: 'mail' }, { key: 'landing.flow.read', icon: 'search' },
  { key: 'landing.flow.cloud', icon: 'folder' }, { key: 'landing.flow.morning', icon: 'send' },
];
const MAILS = [
  { from: 'אחסון לדוגמה', subject: 'חשבונית מס 5012 לחודש דצמבר', pdf: true },
  { from: 'סלולר לדוגמה', subject: 'החשבונית החודשית שלך מוכנה', pdf: true },
  { from: 'ניוזלטר לדוגמה', subject: 'מבצעי סוף שנה', pdf: false },
];

function MiniInvoice({ scanning }: { scanning?: boolean }) {
  return (
    <div className="relative h-full overflow-hidden rounded-xl border border-line bg-white p-4 shadow-soft">
      <div className="flex items-start justify-between">
        <div>
          <div className="display text-base">אחסון לדוגמה</div>
          <div className="mt-1 h-1.5 w-24 rounded bg-line" />
        </div>
        <span className="grid size-8 place-items-center rounded-lg bg-info-tint text-info-deep"><Icon name="list" className="size-4" /></span>
      </div>
      <div className="mt-4 text-xs font-semibold">חשבונית מס 5012</div>
      <div className="mt-3 space-y-2">
        {[80, 64, 72].map((w, i) => <div key={i} className="h-1.5 rounded bg-ground-deep" style={{ width: `${w}%` }} />)}
      </div>
      <div className="mt-4 space-y-1.5 border-t border-line pt-3 text-[11px]">
        <div className="flex justify-between text-muted"><span>מע״מ 18%</span><span className="num">36.00</span></div>
        <div className="flex justify-between font-bold"><span>סה״כ לתשלום</span><span className="num">₪236.00</span></div>
      </div>
      {scanning && <div className="sc-scan" />}
    </div>
  );
}

export function HeroScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.2);
  const step = useSteps(HERO_STEPS, inView, 1);
  const fields: [MessageKey, string][] = [
    ['landing.scene.vendor', 'אחסון לדוגמה'], ['landing.scene.docNo', '5012'], ['landing.scene.date', '01.12.2026'], ['landing.scene.total', '₪236.00'],
  ];
  return (
    <div ref={ref}>
      <Window
        label={<span key={step} className="ch-in inline-flex items-center gap-1.5 rounded-full bg-accent-tint px-2.5 py-1 text-xs font-semibold text-accent-deep">
          {step < 3 ? <span className="ai-dots scale-75"><span /><span /><span /></span> : <Icon name="check" className="size-3.5" />}
          {t(HERO_LABELS[step]!)}
        </span>}>
        <div className="relative h-[310px] p-4 sm:h-[330px]">
          {step === 0 && (
            <div key="inbox" className="space-y-2">
              {MAILS.map((m, i) => (
                <div key={i} className={`sc-mail flex items-center gap-3 rounded-xl border p-3 ${i === 0 ? 'border-accent/40 bg-accent-tint/40' : 'border-line bg-white'}`} style={css({ '--d': `${i * 260}ms` })}>
                  <Avatar name={m.from} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold">{m.from}</span><span className="text-[11px] text-muted">עכשיו</span></div>
                    <div className="truncate text-xs text-muted">{m.subject}</div>
                  </div>
                  {m.pdf && <span className="rounded-md bg-alert-tint px-1.5 py-0.5 text-[10px] font-bold text-alert-deep">PDF</span>}
                </div>
              ))}
              <div className="sc-mail flex items-center gap-2 px-1 pt-1 text-xs text-muted" style={css({ '--d': '900ms' })}>
                <Icon name="check" className="size-4 text-ok" />המייל עם החשבונית זוהה, הניוזלטר דולג
              </div>
            </div>
          )}
          {step === 1 && (
            <div key="read" className="ch-in grid h-full grid-cols-[1fr_1.1fr] gap-4">
              <MiniInvoice scanning />
              <div className="flex flex-col gap-2">
                {fields.map(([k, v], i) => (
                  <div key={k} className="rounded-xl bg-ground px-3 py-2">
                    <div className="text-[11px] text-muted">{t(k)}</div>
                    <div className="min-h-5 text-sm font-semibold"><Typed text={v} on delay={250 + i * 520} caret /></div>
                  </div>
                ))}
                <div className="rc-pop mt-auto flex items-center gap-1.5 text-xs font-semibold text-ok" style={css({ '--d': '2400ms' })}>
                  <Icon name="check" className="size-4" />{t('landing.scene.vat')} {t('landing.scene.vatOk')} · {t('landing.scene.byRecipe')}
                </div>
              </div>
            </div>
          )}
          {step === 2 && (
            <div key="file" className="relative h-full">
              <div className="sc-fly absolute inset-y-4 end-[46%] start-2" style={css({ '--fx': '-150px' })}><MiniInvoice /></div>
              <div className="absolute inset-y-0 end-2 flex w-[42%] flex-col items-center justify-center gap-3 text-center">
                <span className="sc-folder-pop grid size-20 place-items-center rounded-3xl bg-info-tint text-info-deep"><Icon name="folder" className="size-10" /></span>
                <div className="flex flex-wrap items-center justify-center gap-1 text-[11px] font-semibold">
                  {['חשבוניות', '2026', 'תוכנה', 'אחסון 5012.pdf'].map((s, i) => (
                    <span key={s} className="rc-pop inline-flex items-center gap-1" style={css({ '--d': `${700 + i * 260}ms` })}>
                      {i > 0 && <span className="text-muted">‹</span>}
                      <span className={`rounded-md px-1.5 py-0.5 ${i === 3 ? 'bg-info-tint text-info-deep' : 'bg-ground'}`}>{s}</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
          {step === 3 && (
            <div key="sent" className="ch-in flex h-full flex-col items-center justify-center gap-4 text-center">
              <span className="sc-ring grid size-20 place-items-center rounded-full bg-ok text-white">
                <svg viewBox="0 0 20 20" className="sc-check size-10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 10.5 3.5 3.5 7.5-8" /></svg>
              </span>
              <div className="display text-2xl">{t('landing.scene.done')}</div>
              <div className="flex flex-wrap justify-center gap-2 text-xs">
                <span className="rounded-full bg-ok-tint px-3 py-1 font-semibold text-accent-deep">Dropbox ✓</span>
                <span className="rounded-full bg-ok-tint px-3 py-1 font-semibold text-accent-deep">Morning ✓</span>
                <span className="rounded-full bg-ground px-3 py-1 text-muted">{t('landing.scene.untouched')}</span>
              </div>
              <div className="text-sm text-muted">{t('landing.scene.month')}: <b className="text-ink"><CountUp from={23} to={24} on ms={600} /></b></div>
            </div>
          )}
        </div>
        <div className="relative mx-6 mb-5 mt-1 h-12">
          <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded bg-line" />
          <div className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded bg-accent transition-all duration-700" style={{ insetInlineStart: 0, width: `${(step / 3) * 100}%` }} />
          {FLOW.map((f, i) => (
            <div key={f.key} className="absolute top-0 flex -translate-x-1/2 flex-col items-center gap-1 rtl:translate-x-1/2" style={{ insetInlineStart: `${(i / 3) * 100}%` }}>
              <span className={`grid size-7 place-items-center rounded-full transition-all duration-500 ${i <= step ? 'bg-accent text-white scale-110' : 'bg-white text-muted ring-1 ring-line-strong'}`}><Icon name={f.icon} className="size-3.5" /></span>
              <span className={`whitespace-nowrap text-[10px] font-semibold ${i <= step ? 'text-accent-deep' : 'text-muted'}`}>{t(f.key)}</span>
            </div>
          ))}
        </div>
      </Window>
    </div>
  );
}

// ---------- the queue, cleared with a thumb ----------

const Q_STEPS = [1500, 1000, 1700, 1000, 1700, 1000, 2000, 2600];
const Q_BADGE = [4, 4, 2, 2, 1, 1, 1, 0];

export function Phone({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`phone mx-auto w-[300px] ${className}`}>
      <div className="phone-screen h-[590px]">
        <div className="phone-notch" />
        <div className="flex h-10 items-end justify-between px-6 pb-1 text-[11px] font-semibold"><span className="num">9:41</span><span className="tracking-widest">•••</span></div>
        {children}
      </div>
    </div>
  );
}

function AppTop() {
  return (
    <div className="flex items-center justify-between border-b border-line bg-white px-4 py-2.5">
      <span className="flex items-center gap-2"><span className="grid size-7 place-items-center rounded-lg bg-accent text-white"><Icon name="list" className="size-4" /></span><span className="display text-base">{t('app.name')}</span></span>
      <Icon name="bell" className="size-5 text-muted" />
    </div>
  );
}

export function QueueScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const step = useSteps(Q_STEPS, inView, 6);
  const toast = step === 2 ? 'landing.queue.toast1' : step === 4 ? 'landing.queue.toast2' : step === 7 ? 'landing.queue.toast3' : null;
  const btn = 'rounded-lg px-2.5 py-1.5 text-xs font-semibold';
  return (
    <div ref={ref}>
      <Phone>
        <AppTop />
        <div className="px-3 pt-4">
          <div className="mb-3 flex items-center gap-2 px-1">
            <h3 className="display text-xl">{t('landing.queue.title2')}</h3>
            <span key={Q_BADGE[step]} className={`q-bump grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-bold text-white ${Q_BADGE[step] ? 'bg-alert' : 'bg-ok'}`}>{Q_BADGE[step]}</span>
          </div>
          <div className="overflow-hidden rounded-2xl bg-white shadow-soft">
            <div className={`q-row border-b border-line p-3 ${step >= 2 ? 'q-gone' : ''}`}>
              <div className="flex items-center gap-2.5"><Avatar name="אולפן לדוגמה" /><div className="min-w-0 flex-1"><div className="text-sm font-semibold">אולפן לדוגמה</div><div className="text-[11px] text-warn-deep">{t('landing.queue.docs2')}</div></div><span className="num text-sm font-semibold">₪944.00</span></div>
              <div className="mt-2.5 flex gap-1.5">
                <span className={`${btn} bg-accent text-white ${step === 1 ? 'q-press' : ''}`}>{t('landing.queue.business')}</span>
                <span className={`${btn} bg-ground-deep`}>{t('landing.queue.private')}</span>
                <span className={`${btn} text-accent`}>{t('landing.queue.ignore')}</span>
              </div>
            </div>
            <div className={`q-row border-b border-line p-3 ${step >= 4 ? 'q-gone' : ''}`}>
              <div className="flex items-center gap-2.5"><Avatar name="דפוס לדוגמה" /><div className="min-w-0 flex-1"><div className="text-sm font-semibold">דפוס לדוגמה</div><div className="text-[11px] text-warn-deep">{t('landing.queue.newVendor')}</div></div><span className="num text-sm font-semibold">₪82.60</span></div>
              <div className="mt-2.5 flex gap-1.5">
                <span className={`${btn} bg-accent text-white`}>{t('landing.queue.business')}</span>
                <span className={`${btn} bg-ground-deep text-ink ${step === 3 ? 'q-press' : ''}`}>{t('landing.queue.private')}</span>
                <span className={`${btn} text-accent`}>{t('landing.queue.ignore')}</span>
              </div>
            </div>
            <div className={`q-row p-3 ${step >= 7 ? 'q-gone' : ''}`}>
              <div className="flex items-center gap-2.5"><Avatar name="אחסון לדוגמה" /><div className="min-w-0 flex-1"><div className="text-sm font-semibold">אחסון לדוגמה</div><div className="flex items-center gap-1 text-[11px] text-alert-deep"><Icon name="alert" className="size-3.5" />{t('landing.queue.vatBad')}</div></div><span className="num text-sm font-semibold">₪236.00</span></div>
              {step < 6
                ? <div className="mt-2.5 flex gap-1.5"><span className={`${btn} bg-accent text-white ${step === 5 ? 'q-press' : ''}`}>{t('landing.queue.fix')}</span></div>
                : (
                  <div className="ch-in mt-2.5 flex items-center gap-2 rounded-xl bg-ground p-2">
                    <span className="text-[11px] text-muted">{t('landing.scene.vat')}</span>
                    <span className="num flex-1 rounded-lg border border-accent bg-white px-2 py-1 text-sm ring-4 ring-accent/15"><span className="text-muted line-through">50.00</span> <Typed text="36.00" on delay={300} caret /></span>
                    <span className="rc-pop grid size-7 place-items-center rounded-full bg-ok text-white" style={css({ '--d': '900ms' })}><Icon name="check" className="size-4" /></span>
                  </div>
                )}
            </div>
          </div>
          {step === 7 && (
            <div className="ch-in mt-10 flex flex-col items-center gap-2 text-center" style={css({ '--d': '500ms' })}>
              <span className="grid size-16 place-items-center rounded-full bg-ok-tint text-ok"><svg viewBox="0 0 20 20" className="sc-check size-9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 10.5 3.5 3.5 7.5-8" /></svg></span>
              <div className="display text-lg">{t('landing.queue.empty')}</div>
              <div className="text-xs text-muted">{t('landing.queue.emptySub')}</div>
            </div>
          )}
        </div>
        {toast && (
          <div key={step} className="q-toast absolute inset-x-4 bottom-20 flex items-center gap-2 rounded-xl bg-ink px-3 py-2.5 text-xs font-semibold text-white shadow-soft">
            <Icon name="check" className="size-4 text-accent-tint" />{t(toast)}
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 flex justify-around border-t border-line bg-white px-2 pb-4 pt-2 text-muted">
          {(['inbox', 'list', 'chart', 'vendor', 'menu'] as IconName[]).map((n, i) => <Icon key={n} name={n} className={`size-5 ${i === 0 ? 'text-accent' : ''}`} />)}
        </div>
      </Phone>
    </div>
  );
}

// ---------- a paper receipt, sent to the bot ----------

const P_STEPS = [1100, 1500, 2200, 3000];

export function PaperScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const step = useSteps(P_STEPS, inView, 3);
  return (
    <div ref={ref} className="mx-auto w-full max-w-sm overflow-hidden rounded-[1.75rem] bg-[#e9efe9] shadow-[0_30px_70px_-25px_rgb(70_35_45/0.35)] ring-1 ring-line">
      <div className="flex items-center gap-3 bg-white px-4 py-3">
        <span className="grid size-9 place-items-center rounded-full bg-accent text-white"><Icon name="list" className="size-4" /></span>
        <div><div className="text-sm font-semibold">{t('landing.paper.bot')}</div><div className="text-[11px] text-ok">bot</div></div>
      </div>
      <div className="flex h-[400px] flex-col gap-3 p-4">
        <div key={`p${step === 0 ? 'a' : 'b'}`} className="ch-in self-start rounded-2xl rounded-ss-md bg-[#d9f2c9] p-2 shadow-sm">
          <div className="receipt w-36 rotate-[-3deg] px-3 pb-6 pt-3 text-[9px] leading-4 text-ink shadow-md">
            <div className="text-center font-bold">דפוס לדוגמה</div>
            <div className="text-center text-muted">קבלה 1187</div>
            <div className="my-1.5 border-t border-dashed border-line-strong" />
            <div className="flex justify-between"><span>כרטיסי ביקור</span><span className="num">70.00</span></div>
            <div className="flex justify-between"><span>מע״מ</span><span className="num">12.60</span></div>
            <div className="mt-1 flex justify-between font-bold"><span>סה״כ</span><span className="num">82.60</span></div>
          </div>
          <div className="mt-1 text-end text-[10px] text-muted">09:12 ✓✓</div>
        </div>
        {step === 1 && (
          <div className="ch-in flex items-center gap-2 self-end rounded-2xl rounded-se-md bg-white px-3 py-2 text-xs text-muted shadow-sm">
            {t('landing.paper.typing')}<span className="ai-dots text-accent"><span /><span /><span /></span>
          </div>
        )}
        {step >= 2 && (
          <div className="ch-in w-56 self-end rounded-2xl rounded-se-md bg-white p-3 text-xs shadow-sm">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-accent-deep"><Icon name="check" className="size-4" />{t('landing.paper.got')}</div>
            <div className="space-y-1">
              <div className="flex justify-between"><span className="text-muted">{t('landing.scene.vendor')}</span><b><Typed text="דפוס לדוגמה" on delay={200} /></b></div>
              <div className="flex justify-between"><span className="text-muted">{t('landing.scene.total')}</span><b className="num"><Typed text="₪82.60" on delay={700} /></b></div>
              <div className="flex justify-between"><span className="text-muted">{t('landing.scene.vat')}</span><b className="num"><Typed text="12.60" on delay={1100} /></b></div>
            </div>
          </div>
        )}
        {step === 3 && (
          <div className="ch-in self-end rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-white">
            <span className="inline-flex items-center gap-1"><Icon name="folder" className="size-3.5" />{t('landing.paper.filed')}</span>
          </div>
        )}
        <div className="mt-auto flex items-center gap-2 rounded-full bg-white px-3 py-2 text-xs text-muted"><Icon name="camera" className="size-4" /><span className="flex-1">הודעה</span><Icon name="send" className="size-4 text-accent" /></div>
      </div>
    </div>
  );
}

// ---------- recipes: rules first ----------

const R_STEPS = [1600, 1600, 1600, 2800];

export function RecipeScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const step = useSteps(R_STEPS, inView, 3);
  const hit = (s: number, green = false) => (step === s || (step === 3 && s < 3) ? (green ? 'rc-hit-g' : 'rc-hit') : '');
  return (
    <div ref={ref} className="grid gap-4 sm:grid-cols-2">
      <div className="rounded-2xl bg-white p-4 text-sm shadow-soft ring-1 ring-line">
        <div className="mb-2 text-xs font-semibold text-muted">{t('landing.recipe.doc')}</div>
        <div className="space-y-1">
          <div className={`rc-line ltr px-1.5 text-xs ${hit(0)}`}>From: invoices@demo-hosting.example</div>
          <div className="rc-line px-1.5 font-semibold">חשבונית מס 5012</div>
          <div className="rc-line px-1.5 text-muted">אחסון אתר · דצמבר</div>
          <div className={`rc-line px-1.5 ${hit(2, true)}`}>מע״מ 18%: <span className="num">36.00</span></div>
          <div className={`rc-line px-1.5 font-bold ${hit(1)}`}>סה״כ לתשלום: <span className="num">236.00</span></div>
        </div>
        {step === 3 && (
          <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
            {['אחסון לדוגמה', '₪236.00', 'מע״מ 36.00'].map((x, i) => (
              <span key={x} className="rc-pop inline-flex items-center gap-1 rounded-full bg-ok-tint px-2 py-1 font-semibold text-accent-deep" style={css({ '--d': `${i * 160}ms` })}><Icon name="check" className="size-3.5" />{x}</span>
            ))}
          </div>
        )}
      </div>
      <div className="ltr rounded-2xl bg-[#2a2130] p-4 font-mono text-[12px] leading-6 text-[#e9dfe6] shadow-soft">
        <div className="mb-2 font-sans text-xs font-semibold text-[#a79ca8]" dir="rtl">{t('landing.recipe.rule')}</div>
        <div>{'{'}</div>
        <div className="ps-4"><span className="text-[#f2b8c6]">"vendorKey"</span>: <span className="text-[#a7e3c4]">"demo-hosting"</span>,</div>
        <div className={`rc-line ps-4 ${hit(0)}`}><span className="text-[#f2b8c6]">"match"</span>: {'{'} <span className="text-[#f2b8c6]">"senders"</span>: [<span className="text-[#a7e3c4]">"invoices@…"</span>] {'}'},</div>
        <div className="ps-4"><span className="text-[#f2b8c6]">"fields"</span>: {'{'}</div>
        <div className={`rc-line ps-8 ${hit(1)}`}><span className="text-[#f2b8c6]">"total"</span>: {'{'} <span className="text-[#f2b8c6]">"kind"</span>: <span className="text-[#a7e3c4]">"regex"</span>,</div>
        <div className={`rc-line ps-10 ${hit(1)}`}><span className="text-[#f2b8c6]">"pattern"</span>: <span className="text-[#ffd98a]">"<bdi dir="rtl">סה״כ לתשלום</bdi>:\\s*([\\d.,]+)"</span> {'}'}</div>
        <div className="ps-4">{'}'}</div>
        <div>{'}'}</div>
        <div className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-sans text-xs font-semibold transition-all duration-500 ${step === 3 ? 'bg-accent text-white' : 'bg-white/10 text-[#a79ca8]'}`} dir="rtl">
          <Icon name="shield" className="size-3.5" />{t('landing.recipe.noAi')}
        </div>
      </div>
    </div>
  );
}

// ---------- the year at a glance ----------

const CATS = [
  { name: 'תוכנה', color: 'var(--cat-1)' }, { name: 'טלפון נייד', color: 'var(--cat-3)' },
  { name: 'ציוד לעסק', color: 'var(--cat-4)' }, { name: 'פרסום', color: 'var(--cat-5)' },
];
const MONTHS = [
  [3, 2, 0, 1], [2, 2, 1, 0], [4, 2, 0, 3], [3, 2, 4, 0], [2, 2, 0, 1], [4, 2, 1, 2],
  [2, 2, 0, 0], [3, 2, 5, 1], [4, 3, 0, 1], [3, 2, 1, 4], [4, 2, 2, 1], [6, 3, 3, 3],
];
const MONTH_NAMES = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];

export function DashScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const max = Math.max(...MONTHS.map((m) => m.reduce((a, b) => a + b, 0)));
  const shares = CATS.map((_, c) => MONTHS.reduce((a, m) => a + m[c]!, 0));
  const sum = shares.reduce((a, b) => a + b, 0);
  const R = 34, C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <div ref={ref} className={`rounded-[1.5rem] bg-white p-5 shadow-soft ring-1 ring-line ${inView ? 'on' : ''}`}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs text-muted">{t('landing.dash.total')} 2026</div>
          <div className="display text-3xl"><CountUp to={48920} on={inView} format={(n) => `₪${Math.round(n).toLocaleString('he-IL')}`} /></div>
          <div className="text-xs text-muted"><CountUp to={sum} on={inView} /> {t('landing.dash.docs')}</div>
        </div>
        <svg viewBox="0 0 80 80" className="size-20 -rotate-90" aria-hidden="true">
          <circle cx="40" cy="40" r={R} fill="none" stroke="var(--color-ground-deep)" strokeWidth="10" />
          {shares.map((s, i) => {
            const len = (s / sum) * C;
            const seg = <circle key={i} className="donut-seg" cx="40" cy="40" r={R} fill="none" stroke={CATS[i]!.color} strokeWidth="10"
              strokeDasharray={inView ? `${len - 1.5} ${C}` : `0 ${C}`} strokeDashoffset={-acc} style={css({ '--d': `${300 + i * 150}ms` })} />;
            acc += len;
            return seg;
          })}
        </svg>
      </div>
      <div className="mt-5 flex h-40 items-end gap-1.5 sm:gap-2" dir="ltr">
        {MONTHS.map((m, i) => (
          <div key={i} className="flex flex-1 flex-col items-center gap-1">
            <div className="flex w-full flex-col-reverse overflow-hidden rounded-md" style={{ height: `${(m.reduce((a, b) => a + b, 0) / max) * 136}px` }}>
              {m.map((v, c) => v > 0 && <div key={c} className="bar-seg w-full" style={css({ flexGrow: v, background: CATS[c]!.color, '--d': `${i * 60 + c * 40}ms` })} />)}
            </div>
            <span className="text-[9px] text-muted">{MONTH_NAMES[i]}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
        {CATS.map((c) => <span key={c.name} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: c.color }} />{c.name}</span>)}
      </div>
    </div>
  );
}

// ---------- the private side ----------

export function PrivateScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const R = 30, C = 2 * Math.PI * R;
  return (
    <div ref={ref} className={`relative overflow-hidden rounded-[1.75rem] bg-[#f6f1f8] p-5 pt-20 ring-1 ring-[#e8deec] ${inView ? 'on' : ''}`}>
      <div className={`pv-notif absolute inset-x-4 top-4 flex items-center gap-3 rounded-2xl bg-white/95 p-3 shadow-soft backdrop-blur ${inView ? 'show' : ''}`} style={{ transitionDelay: inView ? '500ms' : '0ms' }}>
        <span className="grid size-9 place-items-center rounded-xl bg-[#7a3f98] text-white"><Icon name="bell" className="size-4" /></span>
        <div className="min-w-0 flex-1"><div className="text-xs text-muted">{t('app.name')} · עכשיו</div><div className="text-sm font-semibold">{t('landing.private.notif')}</div></div>
      </div>
      <div className="flex items-center gap-4 rounded-2xl bg-white p-4 shadow-soft">
        <div className="relative size-[76px] shrink-0">
          <svg viewBox="0 0 76 76" className="size-full -rotate-90" aria-hidden="true">
            <circle cx="38" cy="38" r={R} fill="none" stroke="#f1e4f8" strokeWidth="8" />
            <circle className="pv-ring" cx="38" cy="38" r={R} fill="none" stroke="#7a3f98" strokeWidth="8" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={inView ? C * (1 - 20 / 30) : C} />
          </svg>
          <div className="absolute inset-0 grid place-items-center text-center leading-none"><span><b className="display block text-xl"><CountUp to={20} on={inView} /></b><span className="text-[10px] text-muted">{t('landing.private.days')}</span></span></div>
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5d2c77]"><Icon name="shield" className="size-4" />{t('landing.private.renew')}</div>
          <div className="display text-lg">{t('landing.private.car')}</div>
          <div className="text-xs text-muted">ביטוח לדוגמה · <span className="num">₪3,200</span> לשנה</div>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {[
          { name: 'landing.private.washer' as MessageKey, until: '11.2027', w: 0.62, price: '₪2,490' },
          { name: 'landing.private.fridge' as MessageKey, until: '10.2031', w: 0.85, price: '₪6,890' },
        ].map((x, i) => (
          <div key={x.name} className="rounded-2xl bg-white p-3 shadow-soft">
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 place-items-center rounded-xl bg-[#f1e4f8] text-[#5d2c77]"><Icon name="box" className="size-4" /></span>
              <div className="min-w-0 flex-1"><div className="text-sm font-semibold">{t(x.name)}</div><div className="text-[11px] text-muted">{t('landing.private.warranty')} <span className="num">{x.until}</span></div></div>
              <span className="num text-sm font-semibold">{x.price}</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#f1e4f8]"><div className="pv-bar h-full rounded-full bg-[#7a3f98]" style={css({ '--w': x.w, '--d': `${700 + i * 250}ms` })} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- the accountant's package ----------

const A_STEPS = [3200, 3400];

export function AccountantScene() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const step = useSteps(A_STEPS, inView, 1);
  const files = [{ x: '-70px', r: '-14deg' }, { x: '40px', r: '10deg' }, { x: '-20px', r: '-6deg' }, { x: '70px', r: '16deg' }, { x: '0px', r: '4deg' }];
  return (
    <div ref={ref} className="relative overflow-hidden rounded-[1.75rem] bg-white p-6 shadow-soft ring-1 ring-line">
      <div className="relative mx-auto h-56 w-64">
        {step === 0 && files.map((f, i) => (
          <span key={i} className="ac-file absolute start-1/2 top-6 -ms-6 grid h-14 w-12 place-items-center rounded-md border border-line bg-white text-[9px] font-bold text-alert-deep shadow-soft"
            style={css({ '--x': f.x, '--r': f.r, '--d': `${i * 420}ms` })}>PDF</span>
        ))}
        <div className="absolute inset-x-6 bottom-0 h-32">
          <div className="absolute inset-x-0 bottom-0 h-28 rounded-2xl bg-info shadow-soft" />
          <div className="ac-lid absolute inset-x-0 bottom-0 h-24 rounded-2xl bg-[#8796ea]" style={{ transform: step === 0 ? 'perspective(300px) rotateX(-18deg)' : 'none' }} />
          <div className="absolute -top-3 start-3 h-6 w-20 rounded-t-xl bg-info" />
          <div className="absolute inset-x-0 bottom-5 text-center text-white">
            <div className="display text-lg">{t('landing.acct.folder')}</div>
            <div className="text-xs opacity-90"><CountUp key={step} to={14} on={inView} ms={2600} /> {t('landing.acct.files')}</div>
          </div>
        </div>
        {step === 1 && (
          <span className="rc-pop absolute end-0 top-4 flex items-center gap-2 rounded-xl bg-ok-tint px-3 py-2 text-xs font-semibold text-accent-deep shadow-soft">
            <span className="grid size-7 place-items-center rounded-md bg-ok text-[10px] font-bold text-white">X</span>{t('landing.acct.excel')}
          </span>
        )}
      </div>
      <div className={`mt-4 flex items-center justify-center gap-2 text-sm font-semibold transition-colors duration-500 ${step === 1 ? 'text-accent-deep' : 'text-muted'}`}>
        {step === 1 ? <Icon name="check" className="size-4" /> : <span className="ai-dots text-accent"><span /><span /><span /></span>}
        {step === 1 ? t('landing.acct.ready') : t('landing.scene.filing')}
      </div>
    </div>
  );
}
