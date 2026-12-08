import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { freshAccounts, TEST_EMAIL } from './helpers.js';
import { connectDb, openDb, runAsTenant } from '../server/db.js';
import { createApp } from '../server/app.js';
import type { ApiContext } from '../server/routes.js';
import { resetLoginLimiter } from '../server/auth.js';
import { createUser, getInstanceSetting, setInstanceSetting } from '../server/accounts.js';
import { getSettings, updateSettings } from '../server/settings.js';
import type { Deps } from '../server/core/types.js';
import type { GmailSource } from '../server/sources/gmail.js';

process.env.SECRET_KEY = 'test-key-for-unit-tests-only-0123456789';
process.env.APP_PASSWORD = 'correct horse';
const FRIEND = { email: 'friend@test', password: 'long enough pw' };

const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });
beforeEach(() => { openDb(':memory:'); freshAccounts(); resetLoginLimiter(); });

async function boot() {
  const deps = (): Deps => ({
    storage: { exists: async () => ({ exists: false, sameContent: false }), put: async (f, n) => ({ path: `${f}/${n}`, existed: false }) },
    accounting: null, ai: null, settings: getSettings(), now: () => new Date('2026-06-15T09:00:00Z'),
  });
  const ctx: ApiContext = { getDeps: () => ({ deps: deps(), gmail: {} as GmailSource }) };
  const s = await new Promise<Server>((r) => { const x = createApp(ctx).listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return async (email: string, password: string) => {
    const login = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 204);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    return (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
      method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
}

test('the shared bot address: only the owner may set it, and it is stored for the whole server', async () => {
  // dbFile null: the friend's requests run on the test's one database, like the owner's.
  createUser({ ...FRIEND, dbFile: null });
  const login = await boot();
  const friend = await login(FRIEND.email, FRIEND.password);
  const refused = await friend('PUT', '/api/settings', { telegramRelayUrl: 'https://hub.example.test' });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: 'owner_only' });
  assert.equal(getInstanceSetting('telegramRelayUrl'), null);
  assert.equal((await friend('PUT', '/api/settings', { pollMinutes: 20 })).status, 200, 'their own settings stay theirs');

  const owner = await login(TEST_EMAIL, 'correct horse');
  assert.equal((await owner('PUT', '/api/settings', { telegramRelayUrl: 'https://hub.example.test' })).status, 200);
  assert.equal(getInstanceSetting('telegramRelayUrl'), 'https://hub.example.test');
  await owner('PUT', '/api/settings', { telegramRelayUrl: '' });
  assert.equal(getInstanceSetting('telegramRelayUrl'), '', 'cleared by the owner: off for everyone');
});

test('every user\'s settings carry the owner\'s shared bot address once it is set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ic-inst-'));
  const tenant = { id: 'friend-1', db: connectDb(join(dir, 'friend.db')) };
  runAsTenant(tenant, () => { updateSettings({ telegramRelayUrl: 'https://old-own.example.test' }); });
  assert.equal(runAsTenant(tenant, () => getSettings().telegramRelayUrl), 'https://old-own.example.test', 'owner never set one: unchanged');
  setInstanceSetting('telegramRelayUrl', 'https://hub.example.test');
  assert.equal(runAsTenant(tenant, () => getSettings().telegramRelayUrl), 'https://hub.example.test');
  setInstanceSetting('telegramRelayUrl', '');
  assert.equal(runAsTenant(tenant, () => getSettings().telegramRelayUrl), '', 'owner turned it off');
  tenant.db.close();
});
