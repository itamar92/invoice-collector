import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { t } from '../i18n/he.js';
import { LEGAL, LEGAL_UPDATED, UI } from '../legal/content.js';
import type { Lang, LegalDocId } from '../legal/content.js';

const APP_NAME: Record<Lang, string> = { he: t('app.name'), en: 'Invoice Collector' };
const OPERATOR_FALLBACK: Record<Lang, string> = { he: 'מפעיל השרת הזה', en: 'the operator of this server' };

/** Turns email addresses and https links inside a paragraph into links. */
function linkify(text: string): ReactNode[] {
  return text.split(/(https:\/\/[^\s,)]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
    const href = part.startsWith('https://') ? part : `mailto:${part}`;
    return <a key={i} href={href} dir="ltr" className="text-accent underline underline-offset-2">{part}</a>;
  });
}

/** Public page (no login): the privacy policy or the terms of use, in Hebrew or (?lang=en) English. */
export default function Legal({ doc }: { doc: LegalDocId }) {
  const [params] = useSearchParams();
  const lang: Lang = params.get('lang') === 'en' ? 'en' : 'he';
  const [who, setWho] = useState<{ operator: string | null; contact: string | null }>({ operator: null, contact: null });
  useEffect(() => { api.legal().then(setWho, () => { /* generic wording stays */ }); }, []);

  const ui = UI[lang];
  const d = LEGAL[doc][lang];
  const fill = (s: string) => s
    .replace(/\{app\}/g, APP_NAME[lang])
    // Isolated (FSI…PDI) so a Latin name keeps its order inside Hebrew; "Ltd." before a full stop keeps one dot.
    .replace(/\{operator\}(\.?)/g, (_m, dot: string) => {
      const name = who.operator ?? OPERATOR_FALLBACK[lang];
      return `\u2068${dot && name.endsWith('.') ? name.slice(0, -1) : name}\u2069${dot}`;
    })
    .replace(/\{contact\}/g, who.contact ?? ui.noContact);
  const other = doc === 'privacy' ? 'terms' : 'privacy';
  const q = (l: Lang) => (l === 'en' ? '?lang=en' : '');

  useEffect(() => { document.title = `${d.title} · ${APP_NAME[lang]}`; }, [d.title, lang]);

  return (
    <div lang={lang} dir={lang === 'he' ? 'rtl' : 'ltr'} className="mx-auto max-w-2xl p-4 pb-12 md:p-8">
      <nav className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Link to="/" className="text-accent underline underline-offset-2">{ui.back}</Link>
        <Link to={`/${other}${q(lang)}`} className="text-accent underline underline-offset-2">{ui[other]}</Link>
        <Link to={`/${doc}${q(lang === 'he' ? 'en' : 'he')}`} lang={lang === 'he' ? 'en' : 'he'}
          className="ms-auto rounded-full bg-white px-3 py-1 font-medium shadow-soft hover:bg-accent-tint">{ui.other}</Link>
      </nav>
      <article className="panel space-y-5 !rounded-3xl !p-6 leading-relaxed">
        <header className="space-y-1">
          <h1 className="display text-2xl">{d.title}</h1>
          <p className="text-sm text-muted">{APP_NAME[lang]} · {ui.updated} <span dir="ltr">{LEGAL_UPDATED}</span></p>
        </header>
        <p>{linkify(fill(d.intro))}</p>
        {d.sections.map((s) => (
          <section key={s.h} className="space-y-2">
            <h2 className="text-lg font-semibold">{s.h}</h2>
            {s.body.map((b, i) => (typeof b === 'string'
              ? <p key={i}>{linkify(fill(b))}</p>
              : <ul key={i} className="list-disc space-y-1.5 ps-5">{b.list.map((li) => <li key={li}>{linkify(fill(li))}</li>)}</ul>))}
          </section>
        ))}
      </article>
    </div>
  );
}

/** "Privacy policy · Terms of use" links, for the sign-in, invite and settings pages. */
export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <p className={`flex justify-center gap-3 text-xs text-muted ${className}`}>
      <Link to="/privacy" className="underline underline-offset-2 hover:text-accent">{UI.he.privacy}</Link>
      <span aria-hidden="true">·</span>
      <Link to="/terms" className="underline underline-offset-2 hover:text-accent">{UI.he.terms}</Link>
    </p>
  );
}
