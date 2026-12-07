import { listItems } from '../core/items.js';
import type { Item } from '../core/items.js';
import type { ItemState } from '../core/types.js';
import { BOT_MSG, chatLink } from './telegram.js';

/**
 * Chat commands that read the user's own documents (/recent, /attention). They run on the instance that owns
 * the data: the shared bot's hub only forwards the command (it never sees a document) and the instance answers
 * through the same channel a receipt's outcome uses. The hub reads `description` for Telegram's "/" menu and
 * /help, so this table is also where a command is added: the name and wording go live for every user when the
 * hub restarts, the behaviour (`run`) when an instance is updated. An instance that does not know a command the
 * hub forwards answers that it is not supported yet.
 * Names: lowercase Latin letters, digits or "_" (a Telegram rule).
 */
export interface ChatCommand {
  description: string;
  /** Runs inside the user's database scope; returns the reply for the chat. */
  run(): string;
}

const MAX_LISTED = 5;

const STATE_SHORT: Record<ItemState, string> = {
  queued: 'בתור', waiting_ai: 'ממתין ל-AI', needs_attention: 'דורש בדיקה', awaiting_vendor: 'ממתין לסיווג ספק',
  awaiting_backfill_approval: 'ממתין לאישור', ready: 'מוכן לתיוק', stored: 'תויק', done: 'הושלם',
  ignored: 'התעלמות', dismissed: 'כפילות',
};

/** One line per document: vendor · total · date · state, then its link. */
export function itemLine(item: Item): string {
  const f = item.fields;
  const parts = [
    f?.vendorName || item.attachmentName || 'מסמך',
    f?.total != null ? `${f.total.toFixed(2)} ${f.currency ?? ''}`.trim() : null,
    f?.issueDate ? f.issueDate.split('-').reverse().join('/') : null,
    STATE_SHORT[item.state],
  ].filter(Boolean);
  return `${parts.join(' · ')}${chatLink(item.id)}`;
}

/** Documents that wait for the owner (or for something to come back), oldest trouble first is not needed: newest first. */
const NEEDS_YOU: ItemState[] = ['needs_attention', 'awaiting_vendor', 'awaiting_backfill_approval', 'waiting_ai'];

export const CHAT_COMMANDS: Record<string, ChatCommand> = {
  recent: {
    description: 'המסמכים האחרונים שנקלטו',
    run: () => {
      const items = listItems({ excludeState: ['dismissed', 'ignored'], limit: MAX_LISTED });
      return items.length ? `${BOT_MSG.recentTitle}\n\n${items.map(itemLine).join('\n\n')}` : BOT_MSG.recentNone;
    },
  },
  attention: {
    description: 'מסמכים שמחכים לטיפול שלך',
    run: () => {
      const all = listItems({ state: NEEDS_YOU, limit: 200 });
      if (all.length === 0) return BOT_MSG.attentionNone;
      const shown = all.slice(0, MAX_LISTED).map(itemLine).join('\n\n');
      const more = all.length > MAX_LISTED ? `\n\n${BOT_MSG.attentionMore(all.length - MAX_LISTED)}` : '';
      return `${BOT_MSG.attentionTitle(all.length)}\n\n${shown}${more}`;
    },
  },
};

/** The reply to a forwarded or own-bot command; a name this instance does not implement gets a polite refusal. */
export function runChatCommand(name: string): string {
  const cmd = Object.hasOwn(CHAT_COMMANDS, name) ? CHAT_COMMANDS[name] : undefined;
  if (!cmd) return BOT_MSG.commandUnsupported;
  try {
    return cmd.run();
  } catch (e) {
    console.error('chat command failed:', e instanceof Error ? e.message : 'error');
    return BOT_MSG.failed;
  }
}

/** `/name`, `/name@bot` or `/name args` → `name` (lowercase); null when the text is not a command. */
export const commandName = (text: string): string | null => /^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(text.trim())?.[1]?.toLowerCase() ?? null;
