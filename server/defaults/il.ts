import type { Settings } from '../settings.js';

/** Israeli defaults. The only place (with recipes/il/) where Israel-specific values live. */
const CATEGORY_NAMES = [
  'אחזקת אתר אינטרנט',
  'ארנונה - פרטי ועסקי',
  'ביטוחים - ללא רכב',
  'הוצאות אחזקה ותיקונים',
  'הוצאות דואר ותקשורת',
  'הוצאות טלפון נייד',
  'השתלמות וספרות מקצועית',
  'ועד בית - פרטי ועסקי',
  'חשמל - פרטי ועסקי',
  'ייעוץ לעסק',
  'כיבודים',
  'כלי עבודה, ציוד ואחזקה',
  'מים - פרטי ועסקי',
  'נסיעות',
  'נסיעות ומוניות',
  'עבודות חוץ וקבלני משנה',
  'עלויות אחרות',
  'פחת',
  'פרסום וקידום מכירות',
  'ציוד לעסק',
  'רכב - דלק',
  'רכב - אחזקה ותיקונים (ללא דלק)',
  'רכב - ביטוחים',
  'רכב - חניה',
  'רכוש קבוע - מחשבים וציוד מחשוב',
  'רכוש קבוע - ציוד אלקטרוני',
  'רכוש קבוע - רהיטים ואביזרים',
  'רכוש קבוע -רכישה טלפון נייד',
  'רכוש קבוע- כלי נגינה',
  'שירותי הנהלת חשבונות',
  'שירותים מקצועיים',
  'תוכנה',
  'תרומות',
];

/** Starter categories for private papers, added when the private side is first turned on. */
export const IL_PRIVATE_CATEGORIES = [
  'פרטי - מוצרי חשמל ואלקטרוניקה',
  'פרטי - בית וריהוט',
  'פרטי - חשבונות בית',
  'פרטי - רכב',
  'פרטי - בריאות',
  'פרטי - ביטוחים',
  'פרטי - אחר',
] as const;

/**
 * Categories whose documents are purchases worth remembering (equipment, appliances, furniture): they show up in
 * "my things" by themselves. Only the default: a category's own `things` flag, once the owner sets it, decides.
 */
export const IL_THINGS_CATEGORIES: readonly string[] = [
  'ציוד לעסק',
  'רכוש קבוע - מחשבים וציוד מחשוב',
  'רכוש קבוע - ציוד אלקטרוני',
  'רכוש קבוע - רהיטים ואביזרים',
  'רכוש קבוע -רכישה טלפון נייד',
  'רכוש קבוע- כלי נגינה',
  'פרטי - מוצרי חשמל ואלקטרוניקה',
  'פרטי - בית וריהוט',
];
export const isThingsCategory = (c: { name: string; things?: boolean }): boolean => c.things ?? IL_THINGS_CATEGORIES.includes(c.name);

export const IL_DEFAULTS: Settings = {
  locale: 'he',
  currency: 'ILS',
  currencyLabel: 'שח',
  vatRate: 18,
  gmailLabels: [],
  gmailScopes: [],
  storageProvider: 'dropbox', // installs from before Google Drive support were all Dropbox
  storageRoot: '',
  folderTemplate: '{root}/{year}/{category}',
  filenameTemplate: '{date}_{docType}_{vendor}_{description}_{amount}_{currency}',
  categories: CATEGORY_NAMES.map(name => ({ name, sendToAccounting: true })),
  ai: { mode: 'none' },
  morning: { mode: null },
  setupComplete: false,
  backfillDone: false,
  backfillStartedAt: null,
  backfillFinishedAt: null,
  backfillResult: null,
  backfillError: null,
  pollMinutes: 15,
  timezone: 'Asia/Jerusalem',
  lastTickAt: null,
  lastTickError: null,
  lastAiSuccessAt: null,
  lastMissedScanAt: null,
  telegramChatIds: [],
  telegramRelayUrl: '',
  shareRecipes: true,
  ownTaxIds: [],
  autoApproveVendors: true,
  storageInbox: false,
  privateSpace: false,
  privateRoot: '',
  accountant: { enabled: false, name: '', email: '', folder: 'לרואה חשבון', link: '' },
  lastPush: null,
};
