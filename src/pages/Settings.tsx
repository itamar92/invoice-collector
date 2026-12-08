import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { storageConnected } from '../api.js';
import type { Me, SettingsResponse } from '../api.js';
import { AccountSection, UsersSection } from '../components/AccountSections.js';
import {
  AccountantSection, AiSection, CategoriesSection, ConnectionsSection, GeneralSection, LabelSection, OwnBusinessSection, PrivateSection, ResetSection,
  SharedBotAddress, TelegramSection,
} from '../components/SettingsSections.js';
import { ButtonLink, Card, Dot, Icon, Notice, PageTitle, rowCls, useApp } from '../components/ui.js';
import type { IconName } from '../components/ui.js';
import { t } from '../i18n/he.js';
import { connectedName } from '../Layout.js';
import type { MessageKey } from '../i18n/he.js';
import { LegalLinks } from './Legal.js';

interface Section { id: string; key: MessageKey; body: () => ReactNode }
/** `status`: one line for the settings home; `warn` marks something the owner should look at. */
interface Group {
  id: string; key: MessageKey; hint: MessageKey; icon: IconName; adminOnly?: boolean; sections: Section[];
  status: (s: SettingsResponse, me: Me) => { text: string; warn?: boolean } | null;
}

/** Settings in five groups, each on its own page; the home lists them with what each one is set to. */
const GROUPS: Group[] = [
  {
    id: 'connections', key: 'settings.group.connections', hint: 'settings.group.connectionsHint', icon: 'share',
    sections: [
      { id: 'connections', key: 'settings.connections', body: () => <ConnectionsSection /> },
      { id: 'ai', key: 'settings.ai', body: () => <AiSection /> },
      { id: 'telegram', key: 'settings.telegram', body: () => <TelegramSection /> },
      { id: 'accountant', key: 'settings.accountant', body: () => <AccountantSection /> },
    ],
    // Gmail and the cloud are required; Morning, AI and the bot are the owner's choice, so their absence is no warning.
    status: (s) => {
      const off = [
        !s.secrets.gmail_refresh && 'Gmail',
        !storageConnected(s) && connectedName(s.settings.storageProvider),
      ].filter((x): x is string => !!x);
      return off.length ? { text: t('settings.status.notConnected', { names: off.join(', ') }), warn: true } : { text: t('settings.status.allConnected') };
    },
  },
  {
    id: 'collect', key: 'settings.group.collect', hint: 'settings.group.collectHint', icon: 'mail',
    sections: [
      { id: 'label', key: 'settings.label', body: () => <LabelSection /> },
      { id: 'own', key: 'own.title', body: () => <OwnBusinessSection /> },
      { id: 'general', key: 'settings.general', body: () => <GeneralSection /> },
    ],
    status: (s) => ({
      text: s.settings.gmailLabels.length
        ? t('settings.status.labels', { names: s.settings.gmailLabels.join(', ') })
        : t('settings.status.noLabels'),
    }),
  },
  {
    id: 'filing', key: 'settings.group.filing', hint: 'settings.group.filingHint', icon: 'folder',
    sections: [
      { id: 'categories', key: 'settings.categories', body: () => <CategoriesSection /> },
      { id: 'private', key: 'settings.private', body: () => <PrivateSection /> },
    ],
    status: (s) => ({
      text: `${t('settings.status.categories', { n: s.settings.categories.length })} · ${t(s.settings.privateSpace ? 'settings.status.privateOn' : 'settings.status.privateOff')}`,
    }),
  },
  {
    id: 'account', key: 'settings.account', hint: 'settings.group.accountHint', icon: 'pencil',
    sections: [
      { id: 'account', key: 'settings.account', body: () => <AccountSection /> },
      { id: 'reset', key: 'settings.reset', body: () => <ResetSection /> },
    ],
    status: (_s, me) => ({ text: me.email }),
  },
  {
    id: 'admin', key: 'settings.group.admin', hint: 'settings.group.adminHint', icon: 'vendor', adminOnly: true,
    sections: [
      { id: 'users', key: 'settings.users', body: () => <UsersSection /> },
      { id: 'shared-bot', key: 'settings.sharedBot', body: () => <SharedBotAddress /> },
    ],
    status: (s) => ({ text: t(s.settings.telegramRelayUrl ? 'settings.status.sharedBotOn' : 'settings.status.sharedBotOff') }),
  },
];

const groupOf = (sectionId: string) => GROUPS.find((g) => g.sections.some((s) => s.id === sectionId));

/** The settings home: one row per group. Old links (/settings#categories, the OAuth return) land in the right group. */
export default function Settings() {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const { settings, me } = useApp();
  if (params.get('connected')) return <Navigate to={`/settings/connections?${params}`} replace />;
  const old = hash ? groupOf(hash.slice(1)) : undefined;
  if (old && (!old.adminOnly || me.isAdmin)) return <Navigate to={`/settings/${old.id}${hash}`} replace />;
  const groups = GROUPS.filter((g) => !g.adminOnly || me.isAdmin);

  return (
    <div className="space-y-4">
      <PageTitle actions={<ButtonLink to="/setup" variant="ghost">{t('settings.setup')}</ButtonLink>}>{t('settings.title')}</PageTitle>
      <nav aria-label={t('settings.menu')} className="panel">
        <ul>
          {groups.map((g) => {
            const st = settings ? g.status(settings, me) : null;
            return (
              <li key={g.id} className={rowCls}>
                <Link to={`/settings/${g.id}`} className="-mx-2 grid min-h-16 grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-ground">
                  <span aria-hidden="true" className="grid size-9 place-items-center rounded-xl bg-accent-tint text-accent-deep"><Icon name={g.icon} /></span>
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="font-semibold">{t(g.key)}</span>
                      {g.adminOnly && <span className="rounded-md bg-ground-deep px-1.5 py-0.5 text-xs font-medium">{t('settings.ownerOnly')}</span>}
                    </span>
                    <span className="block text-[13px] text-muted">{t(g.hint)}</span>
                    {st && (
                      <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] ${st.warn ? 'font-medium text-alert-deep' : 'text-muted'}`}>
                        {st.warn && <Dot className="bg-alert" />}<bdi className="truncate">{st.text}</bdi>
                      </span>
                    )}
                  </span>
                  <Icon name="back" className="size-4 rotate-180 text-muted" />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <LegalLinks className="py-2" />
    </div>
  );
}

/** One group's page: its sections as cards, with a way back to the settings home. */
export function SettingsGroup() {
  const { group = '' } = useParams();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const connected = params.get('connected');
  const { refreshSettings, me } = useApp();
  const g = GROUPS.find((x) => x.id === group);
  useEffect(() => { if (connected) void refreshSettings(); }, [connected, refreshSettings]);
  // A link to /settings/filing#private lands on that section.
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash, group]);
  if (!g || (g.adminOnly && !me.isAdmin)) return <Navigate to="/settings" replace />;

  return (
    <div className="space-y-4">
      <div>
        <Link to="/settings" className="mb-1 inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-accent">
          <Icon name="back" className="size-4" />{t('settings.title')}
        </Link>
        <PageTitle>{t(g.key)}</PageTitle>
      </div>
      {connected && <Notice tone="ok">{t('setup.connectedToast', { name: connectedName(connected) })}</Notice>}
      {/* Jump links, only where a group has several sections. */}
      {g.sections.length > 1 && (
        <nav aria-label={t('settings.menu')}>
          <ul className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {g.sections.map((s) => (
              <li key={s.id} className="shrink-0">
                <a href={`#${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
                  className="inline-flex min-h-9 items-center rounded-full bg-white px-3.5 text-sm font-medium shadow-soft transition-colors hover:bg-accent-tint">
                  {t(s.key)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {g.sections.map((s) => <Card key={s.id} id={s.id} className="scroll-mt-20 md:scroll-mt-6" title={t(s.key)}>{s.body()}</Card>)}
    </div>
  );
}
