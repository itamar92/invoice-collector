import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import './index.css';
import { api, setUnauthorizedHandler } from './api.js';
import type { Me, SettingsResponse, Summary } from './api.js';
import { AppContext, Button, ErrorText, Loading } from './components/ui.js';
import { setCloudName, t } from './i18n/he.js';
import Layout from './Layout.js';
import Accountant from './pages/Accountant.js';
import Attention from './pages/Attention.js';
import Backfill from './pages/Backfill.js';
import Dashboard from './pages/Dashboard.js';
import Insurance from './pages/Insurance.js';
import PrivateHome from './pages/PrivateHome.js';
import Things from './pages/Things.js';
import MorningCatchup from './pages/MorningCatchup.js';
import MorningDrafts from './pages/MorningDrafts.js';
import Invoices from './pages/Invoices.js';
import ItemDetail from './pages/ItemDetail.js';
import Invite from './pages/Invite.js';
import Legal from './pages/Legal.js';
import Login from './pages/Login.js';
import Missed from './pages/Missed.js';
import Settings, { SettingsGroup } from './pages/Settings.js';
import Setup from './pages/Setup.js';
import Vendors from './pages/Vendors.js';

const Landing = lazy(() => import('./landing/Landing.js'));
/** The public demo lives under /demo: the same app on in-browser demo data (src/demo/mock.ts), no login. */
const DEMO = window.location.pathname === '/demo' || window.location.pathname.startsWith('/demo/');
const landing = <Suspense fallback={<Loading />}><Landing /></Suspense>;

/** Says it is a demo, and the way back. Not shown when the demo is framed inside the landing page. */
function DemoBar() {
  if (window.self !== window.top) return null;
  return (
    <div className="relative z-[70] flex flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-ink px-4 py-2 text-center text-sm text-white">
      <span className="inline-flex items-center gap-2"><span className="size-2 animate-pulse rounded-full bg-warn" />{t('demo.bar')}</span>
      <span className="flex gap-3 font-semibold">
        <a href="/" className="underline underline-offset-4 hover:text-accent-tint">{t('demo.home')}</a>
        <a href="/demo" className="underline underline-offset-4 hover:text-accent-tint">{t('demo.reset')}</a>
      </span>
    </div>
  );
}

/** Until setup is complete every page leads to /setup (keeping ?connected=… from an OAuth callback). */
function ToSetup() {
  const loc = useLocation();
  return <Navigate to={`/setup${loc.search}`} replace />;
}

function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const refreshSummary = useCallback(async () => { try { setSummary(await api.summary(true)); } catch { /* banner keeps last value */ } }, []);
  const refreshSettings = useCallback(async () => { setSettings(await api.settings()); }, []);

  const boot = useCallback(async () => {
    setBootError(null);
    try {
      const who = await api.me();
      const [s, sum] = await Promise.all([api.settings(), api.summary()]);
      setMe(who); setSettings(s); setSummary(sum); setAuthed(true);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setAuthed(false);
      else setBootError((e as Error).message);
    }
  }, []);

  useEffect(() => { setUnauthorizedHandler(() => setAuthed(false)); void boot(); }, [boot]);
  useEffect(() => {
    if (!authed) return;
    const id = setInterval(() => { void refreshSummary(); }, 30_000);
    return () => clearInterval(id);
  }, [authed, refreshSummary]);

  if (bootError) {
    return (
      <div className="mx-auto max-w-md p-6">
        <ErrorText>{bootError}</ErrorText>
        <Button className="mt-3" onClick={() => void boot()}>{t('app.retry')}</Button>
      </div>
    );
  }
  if (authed === null) return <Loading />;
  if (!authed) {
    // Signed out: an invite link signs up; every other address shows the login.
    return (
      <Routes>
        <Route path="/invite/:token" element={<Invite onLoggedIn={() => void boot()} />} />
        <Route index element={landing} />
        <Route path="*" element={<Login onLoggedIn={() => void boot()} />} />
      </Routes>
    );
  }
  if (!settings || !me) return <Loading />;

  // Every "{cloud}" in the Hebrew text names the chosen storage; set before the tree below renders.
  setCloudName(settings.settings.storageProvider === 'gdrive' ? t('conn.gdrive') : t('conn.dropbox'));
  const setupDone = settings.settings.setupComplete;
  const page = (el: React.ReactNode) => (setupDone ? el : <ToSetup />);

  return (
    <AppContext.Provider value={{ me, setMe, summary, settings, refreshSummary, refreshSettings, setSettings }}>
      <Routes>
        <Route path="/setup" element={<Setup />} />
        <Route element={<Layout onLogout={() => setAuthed(false)} />}>
          <Route index element={page(<Navigate to="/attention" replace />)} />
          <Route path="attention" element={page(<Attention />)} />
          <Route path="items/:id" element={page(<ItemDetail />)} />
          <Route path="invoices" element={page(<Invoices />)} />
          <Route path="dashboard" element={page(<Dashboard />)} />
          <Route path="backfill" element={page(<Backfill />)} />
          <Route path="morning" element={page(<MorningCatchup />)} />
          <Route path="morning-drafts" element={page(<MorningDrafts />)} />
          <Route path="private" element={page(<PrivateHome />)} />
          <Route path="private/things" element={page(<Things />)} />
          <Route path="private/insurance" element={page(<Insurance />)} />
          <Route path="private/docs" element={page(<Invoices space="private" />)} />
          <Route path="accountant" element={page(<Accountant />)} />
          <Route path="vendors" element={page(<Vendors />)} />
          <Route path="missed" element={page(<Missed />)} />
          <Route path="settings" element={page(<Settings />)} />
          <Route path="settings/:group" element={page(<SettingsGroup />)} />
          <Route path="login" element={<Navigate to="/" replace />} />
          <Route path="invite/:token" element={<Navigate to="/" replace />} />
          <Route path="*" element={page(<Navigate to="/attention" replace />)} />
        </Route>
      </Routes>
    </AppContext.Provider>
  );
}

// The service worker only shows push notifications (public/sw.js); it caches nothing.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* no push on this browser */ }); });
}

async function start() {
  if (DEMO) (await import('./demo/mock.js')).installDemo();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter basename={DEMO ? '/demo' : undefined}>
        {DEMO && <DemoBar />}
        <Routes>
          {/* Public, signed in or not (Google's OAuth review links to both): no session check, no app shell. */}
          <Route path="/privacy" element={<Legal doc="privacy" />} />
          <Route path="/terms" element={<Legal doc="terms" />} />
          {/* The front page, signed in or not (signed-out visitors also get it at /). */}
          <Route path="/welcome" element={landing} />
          <Route path="*" element={<App />} />
        </Routes>
      </BrowserRouter>
    </StrictMode>,
  );
}
void start();
