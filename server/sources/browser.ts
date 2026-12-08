import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { BROWSER_HEADERS, LinkError, defaultResolve, isBlockedAddress, pdfFrom } from './links.js';
import type { DownloadOptions } from './links.js';

/**
 * Opens a vendor's web page in a headless Chromium, for the links that lead to a page rather than a file
 * (a bill viewer that loads the document with JavaScript, a page that starts the download itself).
 * If the page loads or downloads a PDF on the way, that PDF is the document ('pdf'); otherwise, when asked,
 * the page as shown is printed to a PDF ('page').
 *
 * Network safety: the browser reaches the network only through a small proxy in this process that resolves
 * every host, refuses internal addresses (as downloadPdf does) and connects to the address it checked. That
 * covers what in-browser request interception misses: redirects, WebSockets and subresources of every frame.
 */

/** No Chromium on this server (CHROMIUM_PATH empty or not found). */
export class BrowserUnavailableError extends Error {
  constructor() { super('browser_unavailable'); this.name = 'BrowserUnavailableError'; }
}

const CANDIDATES = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'];

/** The Chromium to use: CHROMIUM_PATH ('' turns the feature off), else the usual install paths. */
export function browserPath(): string | null {
  const env = process.env.CHROMIUM_PATH;
  if (env !== undefined) return env.trim() && existsSync(env.trim()) ? env.trim() : null;
  return CANDIDATES.find((p) => existsSync(p)) ?? null;
}
export const browserAvailable = (): boolean => browserPath() !== null;

export interface RenderOptions {
  resolve?: DownloadOptions['resolve'];
  /** Which resolved addresses are refused; for tests. Default: internal ones, as downloadPdf. */
  isBlocked?: (address: string) => boolean;
  /** For loading and saving the page, after the browser has started (which has LAUNCH_TIMEOUT_MS of its own). */
  timeoutMs?: number;
  maxBytes?: number;
  /** Only a PDF the page loads or downloads counts; never print the page itself. */
  pdfOnly?: boolean;
}
export interface Rendered { pdf: Buffer; kind: 'pdf' | 'page' }
export type RenderFn = (url: string, opts?: RenderOptions) => Promise<Rendered>;

const LAUNCH_TIMEOUT_MS = 90_000;

// One browser at a time: it is the heaviest thing this server runs.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

interface Guard { resolve: NonNullable<RenderOptions['resolve']>; isBlocked: (address: string) => boolean }
interface GuardProxy { url: string; close(): Promise<void>; blocked: string[] }

/** host:port → the first checked address, or null when the host is internal (then it is recorded as blocked). */
async function vet(host: string, g: Guard, blocked: string[]): Promise<string | null> {
  const h = host.replace(/^\[|\]$/g, '');
  let addrs: { address: string }[];
  if (net.isIP(h)) addrs = [{ address: h }];
  else {
    try { addrs = await g.resolve(h); } catch { return null; }
  }
  if (addrs.length === 0 || addrs.some((a) => g.isBlocked(a.address))) {
    blocked.push(h);
    return null;
  }
  return addrs[0].address;
}

/** The filtering forward proxy (HTTP requests and CONNECT tunnels) on 127.0.0.1, for one render. */
async function startGuardProxy(g: Guard): Promise<GuardProxy> {
  const blocked: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = http.createServer(async (req, res) => {
    let target: URL;
    try { target = new URL(req.url ?? ''); } catch { res.writeHead(400).end(); return; }
    if (target.protocol !== 'http:') { res.writeHead(403).end(); return; }
    const addr = await vet(target.hostname, g, blocked);
    if (!addr) { res.writeHead(403).end(); return; }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const up = http.request({
      host: addr, port: Number(target.port) || 80, path: target.pathname + target.search, method: req.method,
      headers: { ...headers, host: target.host },
    }, (upRes) => { res.writeHead(upRes.statusCode ?? 502, upRes.headers); upRes.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  server.on('connect', async (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => {});
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '');
    const addr = m ? await vet(m[1], g, blocked) : null;
    if (!m || !addr) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = net.connect(Number(m[2]), addr, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    sockets.add(up);
    up.on('close', () => sockets.delete(up));
    up.on('error', () => client.destroy());
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    blocked,
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
}

/** See the top of this file. Throws LinkError (link_blocked / link_failed / link_not_pdf / link_too_large). */
export const renderPage: RenderFn = async (url, opts = {}) => {
  const exe = browserPath();
  if (!exe) throw new BrowserUnavailableError();
  const guard: Guard = { resolve: opts.resolve ?? defaultResolve, isBlocked: opts.isBlocked ?? isBlockedAddress };
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 45_000;
  let start: URL;
  try { start = new URL(url); } catch { throw new LinkError('link_blocked', 'invalid url'); }
  if (start.protocol !== 'http:' && start.protocol !== 'https:') throw new LinkError('link_blocked', `scheme not allowed: ${start.protocol}`);
  if (!(await vet(start.hostname, guard, []))) throw new LinkError('link_blocked', 'host resolves to a blocked address');

  return serial(async () => {
    const { chromium } = await import('playwright-core');
    const proxy = await startGuardProxy(guard);
    // The page's time budget starts once the browser is up: a cold start on a small VM can itself take a while.
    let deadline = 0;
    const left = () => Math.max(1_000, deadline - Date.now());
    // In a container Chromium's own sandbox cannot start (no user namespaces); the container is the boundary.
    const noSandbox = process.env.CHROMIUM_NO_SANDBOX === '1' || process.getuid?.() === 0;
    const browser = await chromium.launch({
      executablePath: exe, headless: true, timeout: LAUNCH_TIMEOUT_MS,
      // Playwright also adds <-loopback>, so even localhost goes through the proxy (and is refused there).
      proxy: { server: proxy.url },
      args: [...(noSandbox ? ['--no-sandbox'] : []), '--disable-dev-shm-usage'],
    }).catch(async (e) => { await proxy.close(); throw new LinkError('link_failed', `browser did not start: ${(e as Error).message.split('\n')[0]}`); });
    deadline = Date.now() + timeoutMs;
    try {
      const context = await browser.newContext({
        serviceWorkers: 'block', acceptDownloads: true, locale: 'he-IL',
        userAgent: BROWSER_HEADERS['user-agent'], viewport: { width: 1100, height: 1400 },
      });
      // Pages may only fetch over http(s); file:, ftp: and the like are refused before reaching the network.
      await context.route(/^(?!https?:|data:|blob:)/i, (route) => route.abort('blockedbyclient'));
      const page = await context.newPage();

      const found: Buffer[] = [];
      let tooLarge = false;
      const pending: Promise<void>[] = [];
      const keep = (buf: Buffer) => {
        if (buf.length > maxBytes) { tooLarge = true; return; }
        const pdf = pdfFrom(buf);
        if (pdf) found.push(pdf);
      };
      page.on('response', (r) => {
        const type = r.headers()['content-type'] ?? '';
        if (!/pdf|octet-stream/i.test(type) && !/\.pdf(\?|$)/i.test(r.url())) return;
        const len = Number(r.headers()['content-length']);
        if (len > maxBytes) { tooLarge = true; return; }
        pending.push(r.body().then(keep, () => {}));
      });
      page.on('download', (d) => {
        pending.push(d.path().then((p) => readFile(p)).then(keep, () => {}));
      });

      let status = 0;
      let navError: string | null = null;
      try {
        const res = await page.goto(start.toString(), { waitUntil: 'load', timeout: left() });
        status = res?.status() ?? 0;
      } catch (e) {
        navError = (e as Error).message.split('\n')[0];
      }
      // A viewer loads the document after the page itself: wait for the network to settle (bounded).
      await page.waitForLoadState('networkidle', { timeout: Math.min(12_000, left()) }).catch(() => {});
      await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, Math.min(10_000, left())))]);

      if (found.length) return { pdf: found.sort((a, b) => b.length - a.length)[0], kind: 'pdf' as const };
      if (tooLarge) throw new LinkError('link_too_large', 'document over limit');
      if (proxy.blocked.includes(start.hostname) || (navError && proxy.blocked.length && status === 0)) {
        throw new LinkError('link_blocked', 'the page leads to a blocked address');
      }
      if (navError && !/download is starting/i.test(navError)) throw new LinkError('link_failed', `browser: ${navError}`);
      if (status >= 400) throw new LinkError('link_failed', `http ${status}`);
      if (opts.pdfOnly) throw new LinkError('link_not_pdf', 'the page shows no PDF');
      await page.emulateMedia({ media: 'screen' }); // what the owner sees, not the site's print layout
      const pdf = await page.pdf({
        format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '8mm', right: '8mm' },
      });
      return { pdf, kind: 'page' as const };
    } finally {
      await browser.close().catch(() => {});
      await proxy.close();
    }
  });
};
