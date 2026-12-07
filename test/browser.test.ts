import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { browserAvailable, renderPage } from '../server/sources/browser.js';
import { LinkError } from '../server/sources/links.js';

// A real headless Chromium against a local server. Skipped where no Chromium is installed.
const skip = !browserAvailable() && 'no Chromium on this machine';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const hits: string[] = [];
let server: http.Server;
let port = 0;

before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    const html = (body: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><body>${body}</body></html>`); };
    switch (req.url) {
      case '/viewer': // a bill viewer that loads the document with JavaScript
        return html(`<div id="v">טוען…</div><script>fetch('/api/doc').then(r => r.blob()).then(() => { document.getElementById('v').textContent = 'ok'; });</script>`);
      case '/api/doc': res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(PDF);
      case '/doc.pdf': res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="bill.pdf"' }); return res.end(PDF);
      case '/plain': return html('<h1>החשבון שלך</h1><p>סה"כ לתשלום: 123.45 ₪</p>');
      case '/redir': res.writeHead(302, { location: 'http://internal.test/meta' }); return res.end();
      case '/sneaky': // tries the server's own loopback, which the guard refuses
        return html(`<p>hi</p><img src="http://127.0.0.1:${port}/secret-img"><script>fetch('http://localhost:${port}/secret-fetch').catch(() => {});</script>`);
      case '/missing': res.writeHead(404); return res.end('no');
      default: res.writeHead(404); return res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
  port = (server.address() as AddressInfo).port;
});
after(() => server?.close());

// public.test is "public" (127.0.0.3 here); 127.0.0.1 and 10.x stand for internal addresses.
const opts = {
  resolve: async (h: string) => [{ address: h === 'internal.test' ? '10.0.0.5' : h === 'localhost' ? '127.0.0.1' : '127.0.0.3', family: 4 }],
  isBlocked: (a: string) => a === '127.0.0.1' || a.startsWith('10.'),
  timeoutMs: 30_000,
};
const at = (path: string) => `http://public.test:${port}${path}`;
const code = (c: string) => (e: unknown) => e instanceof LinkError && e.code === c;

test('a viewer page that fetches its PDF: that PDF is the document', { skip }, async () => {
  const r = await renderPage(at('/viewer'), opts);
  assert.equal(r.kind, 'pdf');
  assert.deepEqual(r.pdf, PDF);
});

test('a link straight to a PDF download: the downloaded file', { skip }, async () => {
  const r = await renderPage(at('/doc.pdf'), opts);
  assert.equal(r.kind, 'pdf');
  assert.deepEqual(r.pdf, PDF);
});

test('a page with no PDF is printed as one; pdfOnly refuses it', { skip }, async () => {
  const r = await renderPage(at('/plain'), opts);
  assert.equal(r.kind, 'page');
  assert.equal(r.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  await assert.rejects(renderPage(at('/plain'), { ...opts, pdfOnly: true }), code('link_not_pdf'));
});

test('a redirect to an internal address is refused', { skip }, async () => {
  await assert.rejects(renderPage(at('/redir'), opts), code('link_blocked'));
  await assert.rejects(renderPage('http://internal.test/x', opts), code('link_blocked'));
  await assert.rejects(renderPage('file:///etc/passwd', opts), code('link_blocked'));
});

test('subresources on loopback never reach it, and an error page is not printed', { skip }, async () => {
  hits.length = 0;
  const r = await renderPage(at('/sneaky'), opts);
  assert.equal(r.kind, 'page');
  assert.deepEqual(hits.filter((h) => h.startsWith('/secret')), []);
  await assert.rejects(renderPage(at('/missing'), opts), code('link_failed'));
});
