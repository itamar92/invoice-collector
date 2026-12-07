import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z, ZodError } from 'zod';
import { getDb } from '../db.js';
import {
  BOT_MSG, pickFile, pollTelegram, telegramApi, TelegramError, type TelegramApi, type TgUpdate,
} from '../sources/telegram.js';
import { UploadError } from '../sources/upload.js';
import { CHAT_COMMANDS, commandName } from '../sources/chatCommands.js';

/**
 * Shared Telegram bot ("hub"): one bot serves many instances of this app, so their owners need no bot of their
 * own. An instance registers, asks for a pairing link (t.me/<bot>?start=<code>), and once its owner presses
 * Start in that chat, every receipt sent there is handed to that instance.
 *
 * The hub keeps no document: it stores Telegram's file id and fetches the bytes from Telegram only when the
 * owning instance asks for them. Instances long-poll the hub, so they need no public address.
 * Enabled by RELAY_BOT_TOKEN (see server.ts); RELAY_INVITE_KEY limits who may register.
 */

export interface HubOptions {
  token: string;
  /** When set, registering an instance requires this key. */
  inviteKey?: string;
  /** Injectable for tests; default is the real Bot API client for `token`. */
  api?: TelegramApi;
  now?: () => Date;
}

const PAIR_CODE_MS = 15 * 60_000;
const UPDATE_KEEP_MS = 7 * 24 * 60 * 60_000;
const MAX_WAIT_SEC = 30;
const REGISTRATIONS_PER_HOUR = 10;

const sha256hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a: string, b: string) => crypto.timingSafeEqual(Buffer.from(sha256hex(a)), Buffer.from(sha256hex(b)));

type Tenant = { id: string };
const tenantOf = (res: Response) => res.locals.tenant as Tenant;

/** An instance that has not polled the hub for this long is shown as idle by /status. */
const APP_IDLE_MS = 3 * 60_000;
/**
 * A forwarded command (see server/sources/chatCommands.ts) waits in relay_updates like a document does, marked by
 * this prefix on file_id (a Telegram file id never contains ":"). One older than this is dropped unanswered: an
 * answer to "/recent" hours later would only confuse.
 */
const COMMAND_PREFIX = 'cmd:';

/** True when the instance has not polled the hub recently enough to be expected to answer soon. */
function isAppIdle(tenantId: string, now: Date): boolean {
  const seen = getDb().prepare('SELECT last_seen_at AS t FROM relay_tenants WHERE id = ?').get(tenantId) as { t: string | null } | undefined;
  return !seen?.t || now.getTime() - new Date(seen.t).getTime() > APP_IDLE_MS;
}
const COMMAND_KEEP_MS = 10 * 60_000;

interface CommandContext { chatId: string; tenantId: string; now: Date }
interface HubCommand {
  /** Shown in Telegram's "/" menu and in /help. */
  description: string;
  run(c: CommandContext): Promise<string> | string;
}

/**
 * The chat commands of the shared bot, in menu order. This table is the single place to add, change or remove
 * one: the replies, the "/" menu (pushed to Telegram at hub start) and /help all read it, and because every
 * instance talks to this one hub, a change shows up for all of them as soon as the hub is redeployed.
 * Names are lowercase Latin letters, digits or "_" (a Telegram rule). Commands here are answered by the hub
 * itself; they cannot read an instance's documents (those never reach the hub).
 */
function hubCommands(db: () => ReturnType<typeof getDb>): Record<string, HubCommand> {
  const list = (): string => [...Object.entries(table), ...Object.entries(CHAT_COMMANDS)]
    .map(([name, c]) => `/${name} - ${c.description}`).join('\n');
  const table: Record<string, HubCommand> = {
    help: { description: 'מה אפשר לשלוח לבוט', run: () => `${BOT_MSG.help}\n\n${BOT_MSG.commandsTitle}\n${list()}` },
    status: {
      description: 'מצב החיבור והמסמכים הממתינים',
      run: ({ tenantId, now }) => {
        const waiting = (db().prepare('SELECT COUNT(*) AS n FROM relay_updates WHERE tenant_id = ?').get(tenantId) as { n: number }).n;
        return `${BOT_MSG.statusLinked(waiting)}${isAppIdle(tenantId, now) ? `\n${BOT_MSG.statusAppIdle}` : ''}`;
      },
    },
    stop: {
      description: 'ניתוק הצ\'אט הזה',
      run: ({ chatId }) => { db().prepare('DELETE FROM relay_chats WHERE chat_id = ?').run(chatId); return BOT_MSG.unlinked; },
    },
  };
  return table;
}
/** Telegram sends a bare `/start` when someone opens the bot without a pairing link. */
const COMMAND_ALIASES: Record<string, string> = { start: 'help' };

export function createHub(opts: HubOptions) {
  const api = opts.api ?? telegramApi(opts.token);
  const clock = opts.now ?? (() => new Date());
  /** Instances waiting in a long poll, woken when a document arrives for them. */
  const waiters = new Map<string, Set<() => void>>();
  const registrations = new Map<string, number[]>();
  let botName: string | null = null;
  const commands = hubCommands(getDb);
  const menu = () => [...Object.entries(commands), ...Object.entries(CHAT_COMMANDS)]
    .map(([command, c]) => ({ command, description: c.description }));

  async function botUsername(): Promise<string> {
    botName ??= (await api.getMe()).username || null;
    if (!botName) throw new TelegramError('telegram: bot has no username');
    return botName;
  }

  const wake = (tenantId: string) => { for (const w of waiters.get(tenantId) ?? []) w(); };
  const pending = (tenantId: string) => {
    const db = getDb();
    db.prepare('DELETE FROM relay_updates WHERE file_id LIKE ? AND created_at < ?')
      .run(`${COMMAND_PREFIX}%`, new Date(clock().getTime() - COMMAND_KEEP_MS).toISOString());
    return (db.prepare('SELECT id, file_id AS fileId, file_name AS fileName FROM relay_updates WHERE tenant_id = ? ORDER BY id LIMIT 5')
      .all(tenantId) as { id: number; fileId: string; fileName: string | null }[])
      .map((u) => u.fileId.startsWith(COMMAND_PREFIX)
        ? { id: u.id, fileName: null, command: u.fileId.slice(COMMAND_PREFIX.length) }
        : { id: u.id, fileName: u.fileName, command: null });
  };


  // ---------- Telegram side ----------

  async function handle(update: TgUpdate): Promise<void> {
    const msg = update.message;
    if (!msg) return;
    const db = getDb();
    const chatId = String(msg.chat.id);
    const text = (msg.text ?? '').trim();
    const now = clock();

    const start = /^\/start(?:@\w+)?\s+([\w-]{8,64})$/.exec(text);
    if (start) {
      const row = db.prepare('SELECT tenant_id FROM relay_pair_codes WHERE code = ? AND expires_at > ?')
        .get(start[1], now.getTime()) as { tenant_id: string } | undefined;
      if (!row) { await api.sendMessage(chatId, BOT_MSG.badCode); return; }
      const name = [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ') || msg.chat.title || msg.chat.username || null;
      db.transaction(() => {
        db.prepare('DELETE FROM relay_pair_codes WHERE code = ?').run(start[1]); // one use
        db.prepare(`INSERT INTO relay_chats (chat_id, tenant_id, name, linked_at) VALUES (?, ?, ?, ?)
                    ON CONFLICT(chat_id) DO UPDATE SET tenant_id = excluded.tenant_id, name = excluded.name, linked_at = excluded.linked_at`)
          .run(chatId, row.tenant_id, name?.slice(0, 100) ?? null, now.toISOString());
      })();
      await api.sendMessage(chatId, BOT_MSG.linked);
      return;
    }

    const chat = db.prepare('SELECT tenant_id FROM relay_chats WHERE chat_id = ?').get(chatId) as { tenant_id: string } | undefined;
    if (!chat) { await api.sendMessage(chatId, BOT_MSG.sharedNotLinked); return; }
    const cmd = commandName(text);
    const hubKey = cmd ? COMMAND_ALIASES[cmd] ?? cmd : null;
    const command = hubKey && Object.hasOwn(commands, hubKey) ? commands[hubKey] : undefined;
    if (command) {
      await api.sendMessage(chatId, await command.run({ chatId, tenantId: chat.tenant_id, now }));
      return;
    }
    if (cmd && Object.hasOwn(CHAT_COMMANDS, cmd)) { // answered by the user's own instance, which owns the data
      db.prepare('INSERT INTO relay_updates (tenant_id, chat_id, file_id, file_name, created_at) VALUES (?, ?, ?, NULL, ?)')
        .run(chat.tenant_id, chatId, `${COMMAND_PREFIX}${cmd}`, now.toISOString());
      wake(chat.tenant_id);
      if (isAppIdle(chat.tenant_id, now)) await api.sendMessage(chatId, BOT_MSG.commandAppIdle);
      return;
    }
    const file = pickFile(msg);
    if (!file) { await api.sendMessage(chatId, BOT_MSG.help); return; }
    if ('refuse' in file) { await api.sendMessage(chatId, file.refuse); return; }
    // Telegram re-delivers the last batch after a hub restart (the read position is in memory): the same file
    // already waiting for this chat is not queued, and not answered, a second time.
    const queued = db.transaction(() => {
      db.prepare('DELETE FROM relay_updates WHERE created_at < ?').run(new Date(now.getTime() - UPDATE_KEEP_MS).toISOString());
      db.prepare('DELETE FROM relay_pair_codes WHERE expires_at <= ?').run(now.getTime());
      if (db.prepare('SELECT 1 FROM relay_updates WHERE tenant_id = ? AND chat_id = ? AND file_id = ?').get(chat.tenant_id, chatId, file.fileId)) return false;
      db.prepare('INSERT INTO relay_updates (tenant_id, chat_id, file_id, file_name, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(chat.tenant_id, chatId, file.fileId, file.name.slice(0, 200), now.toISOString());
      return true;
    })();
    if (!queued) return;
    wake(chat.tenant_id);
    // Say so when nobody is there to read it now, instead of promising a reading that will not start yet.
    await api.sendMessage(chatId, isAppIdle(chat.tenant_id, now) ? BOT_MSG.receivedAppIdle : BOT_MSG.reading);
  }

  // ---------- instance side (HTTP) ----------

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown): RequestHandler =>
    (req, res, next) => { Promise.resolve().then(() => fn(req, res)).catch(next); };
  const fail = (res: Response, status: number, error: string) => { res.status(status).json({ error }); };

  /** Bearer `<tenant id>.<secret>`; only the secret's hash is stored. */
  const requireTenant: RequestHandler = (req, res, next) => {
    const m = /^Bearer ([0-9a-f-]{36})\.([\w-]{20,100})$/.exec(req.headers.authorization ?? '');
    const row = m ? getDb().prepare('SELECT secret_hash FROM relay_tenants WHERE id = ?').get(m[1]) as { secret_hash: string } | undefined : undefined;
    if (!m || !row || !crypto.timingSafeEqual(Buffer.from(sha256hex(m[2])), Buffer.from(row.secret_hash))) {
      fail(res, 401, 'unauthorized');
      return;
    }
    getDb().prepare('UPDATE relay_tenants SET last_seen_at = ? WHERE id = ?').run(clock().toISOString(), m[1]);
    res.locals.tenant = { id: m[1] } satisfies Tenant;
    next();
  };

  const router = express.Router();

  router.post('/register', wrap((req, res) => {
    const { invite } = z.object({ invite: z.string().max(200).optional() }).parse(req.body ?? {});
    if (opts.inviteKey && !(invite && safeEqual(invite, opts.inviteKey))) return fail(res, 403, 'invite_required');
    const ip = req.ip ?? 'unknown';
    const t = clock().getTime();
    const recent = (registrations.get(ip) ?? []).filter((x) => t - x < 60 * 60_000);
    if (recent.length >= REGISTRATIONS_PER_HOUR) return fail(res, 429, 'too_many_attempts');
    registrations.set(ip, [...recent, t]);
    const id = crypto.randomUUID();
    const secret = crypto.randomBytes(32).toString('base64url');
    getDb().prepare('INSERT INTO relay_tenants (id, secret_hash, created_at) VALUES (?, ?, ?)')
      .run(id, sha256hex(secret), clock().toISOString());
    res.status(201).json({ auth: `${id}.${secret}` });
  }));

  router.post('/pair', requireTenant, wrap(async (_req, res) => {
    let username: string;
    try { username = await botUsername(); } catch { return fail(res, 502, 'telegram_unavailable'); }
    const code = crypto.randomBytes(18).toString('base64url');
    const expiresAt = clock().getTime() + PAIR_CODE_MS;
    getDb().prepare('INSERT INTO relay_pair_codes (code, tenant_id, expires_at) VALUES (?, ?, ?)').run(code, tenantOf(res).id, expiresAt);
    res.json({ url: `https://t.me/${username}?start=${code}`, expiresAt: new Date(expiresAt).toISOString() });
  }));

  router.get('/status', requireTenant, wrap(async (_req, res) => {
    let username: string | null = null;
    try { username = await botUsername(); } catch { /* Telegram down: the list below is still true */ }
    const chats = getDb().prepare(
      'SELECT chat_id AS id, name, linked_at AS linkedAt FROM relay_chats WHERE tenant_id = ? ORDER BY linked_at').all(tenantOf(res).id);
    res.json({ botUsername: username, chats });
  }));

  router.delete('/chats/:id', requireTenant, wrap((req, res) => {
    const r = getDb().prepare('DELETE FROM relay_chats WHERE chat_id = ? AND tenant_id = ?').run(String(req.params.id), tenantOf(res).id);
    if (r.changes === 0) return fail(res, 404, 'not_found');
    res.json({ ok: true });
  }));

  // Long poll: answers at once when documents wait, else when one arrives or `wait` seconds pass.
  router.get('/updates', requireTenant, wrap(async (req, res) => {
    const { wait } = z.object({ wait: z.coerce.number().int().min(0).max(MAX_WAIT_SEC).default(0) }).parse(req.query);
    const id = tenantOf(res).id;
    let updates = pending(id);
    if (updates.length === 0 && wait > 0) {
      await new Promise<void>((resolve) => {
        const set = waiters.get(id) ?? new Set();
        waiters.set(id, set);
        const done = () => { clearTimeout(timer); set.delete(done); if (set.size === 0) waiters.delete(id); resolve(); };
        const timer = setTimeout(done, wait * 1000);
        set.add(done);
        req.on('close', done);
      });
      updates = pending(id);
    }
    res.json({ updates });
  }));

  const ownUpdate = (req: Request, res: Response) => getDb().prepare(
    'SELECT id, chat_id, file_id FROM relay_updates WHERE id = ? AND tenant_id = ?')
    .get(Number(req.params.id) || 0, tenantOf(res).id) as { id: number; chat_id: string; file_id: string } | undefined;

  router.get('/updates/:id/file', requireTenant, wrap(async (req, res) => {
    const u = ownUpdate(req, res);
    if (!u || u.file_id.startsWith(COMMAND_PREFIX)) return fail(res, 404, 'not_found'); // a command has no file
    try {
      res.type('application/octet-stream').send(await api.download(u.file_id));
    } catch (e) {
      if (e instanceof UploadError) return fail(res, 413, 'too_large');
      if (e instanceof TelegramError) return fail(res, e.status === 400 ? 410 : 502, e.status === 400 ? 'file_gone' : 'telegram_unavailable');
      throw e;
    }
  }));

  // The instance is finished with the document: forget it and pass its answer on to the chat.
  router.post('/updates/:id/done', requireTenant, wrap(async (req, res) => {
    const { reply } = z.object({ reply: z.string().max(1500).optional() }).parse(req.body ?? {});
    const u = ownUpdate(req, res);
    if (!u) return fail(res, 404, 'not_found');
    getDb().prepare('DELETE FROM relay_updates WHERE id = ?').run(u.id);
    if (reply) await api.sendMessage(u.chat_id, reply).catch(() => { /* the document is in; only the note is lost */ });
    res.json({ ok: true });
  }));

  router.use((_req, res) => { fail(res, 404, 'not_found'); });
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return fail(res, 400, 'invalid_request');
    console.error('relay hub error:', err instanceof Error ? err.message : 'error');
    fail(res, 500, 'internal_error');
  });

  return {
    router,
    handle,
    /** The "/" menu the hub publishes to Telegram. */
    menu,
    /** Starts reading the shared bot's messages and publishes the command menu (best effort). */
    start: () => {
      api.setCommands?.(menu()).catch((e) => console.error('relay hub: command menu not updated:', e instanceof Error ? e.message : 'error'));
      return pollTelegram({ getToken: () => opts.token, makeApi: () => api, handle: (_api, u) => handle(u) });
    },
  };
}
