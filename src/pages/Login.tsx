import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { Button, ErrorText, Field, inputCls } from '../components/ui.js';
import { t, tDyn } from '../i18n/he.js';
import { Brand } from '../Layout.js';
import { HOME_EN } from '../legal/content.js';
import { LegalLinks } from './Legal.js';

/** "Sign in with Google": a full-page redirect through Google and back. */
export function GoogleButton({ label, invite }: { label: string; invite?: string }) {
  const href = `/api/auth/google/start${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
  return (
    <a href={href} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-line-strong bg-white px-3 text-sm font-medium transition-colors hover:bg-accent-tint">
      <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
        <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z" />
        <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
        <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z" />
        <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
      </svg>
      {label}
    </a>
  );
}

export function OrLine() {
  return (
    <div className="flex items-center gap-3 text-xs text-muted">
      <span className="h-px flex-1 bg-line" />{t('login.or')}<span className="h-px flex-1 bg-line" />
    </div>
  );
}

export default function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const code = params.get('error');
    return code ? tDyn(`login.err.${code}`, 'login.err.google_failed') : null;
  });

  useEffect(() => { api.authOptions().then((o) => setGoogle(o.google), () => {}); }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.login(email.trim(), password);
      onLoggedIn();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(status === 401 ? t('login.failed') : status === 429 ? t('login.tooMany') : (err as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto grid min-h-dvh max-w-4xl content-center gap-6 p-4 md:grid-cols-[1fr_24rem] md:items-start md:gap-10 md:p-8">
      {/* Home page: what the app is and why it asks for Google access (Google's OAuth review reads this). */}
      <header className="space-y-3 md:col-start-1 md:row-start-1 md:pt-6">
        <h1><Brand className="[&_.display]:text-2xl" /></h1>
        <p className="text-base leading-relaxed">{t('home.tagline')}</p>
      </header>

      <form onSubmit={submit} className="panel w-full space-y-4 !rounded-3xl !p-6 md:col-start-2 md:row-span-2 md:row-start-1">
        <h2 className="text-lg font-semibold">{t('login.title')}</h2>
        <Field label={t('login.email')}>
          <input type="text" dir="ltr" autoComplete="username" inputMode="email" className={inputCls}
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={t('login.password')}>
          <input type="password" autoComplete="current-password" className={inputCls}
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" className="w-full" loading={busy} disabled={!email.trim() || !password}>{t('login.submit')}</Button>
        {google && <><OrLine /><GoogleButton label={t('login.google')} /></>}
        <ErrorText>{error}</ErrorText>
        <p className="text-center text-xs text-muted">{t('home.invite')}</p>
      </form>

      <div className="space-y-5 text-sm leading-relaxed md:col-start-1 md:row-start-2">
        <section className="space-y-2">
          <h2 className="font-semibold">{t('home.what')}</h2>
          <ul className="list-disc space-y-1.5 ps-5">
            {(['home.f1', 'home.f2', 'home.f3', 'home.f4'] as const).map((k) => <li key={k}>{t(k)}</li>)}
          </ul>
        </section>
        <section className="space-y-2">
          <h2 className="font-semibold">{t('home.googleTitle')}</h2>
          <p>{t('home.google')}</p>
        </section>
        <section lang="en" dir="ltr" className="space-y-2 border-t border-line pt-4 text-muted">
          <h2 className="font-semibold text-ink">{HOME_EN.title}</h2>
          <p>{HOME_EN.body}</p>
          <p>{HOME_EN.google}</p>
          <p className="flex gap-3">
            <Link to="/privacy?lang=en" className="underline underline-offset-2 hover:text-accent">Privacy Policy</Link>
            <span aria-hidden="true">·</span>
            <Link to="/terms?lang=en" className="underline underline-offset-2 hover:text-accent">Terms of Use</Link>
          </p>
        </section>
        <LegalLinks className="!justify-start" />
      </div>
    </div>
  );
}
