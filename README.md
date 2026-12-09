# invoice-collector

Self-hosted invoice collector. It reads invoices and receipts from Gmail, extracts the fields with per-vendor
recipes (JSON rules) and an AI fallback, files the PDF in Dropbox or Google Drive, and hands expenses to your accounting system
(Morning). One instance serves several users (the owner plus friends invited by link), each with their own
database, connections and settings; sign in with a password or with Google. Hebrew right-to-left UI; Israeli defaults (VAT 18%, ILS, category names,
folder and filename conventions) are isolated in `server/defaults/il.ts` and `recipes/il/` and are all
overridable in Settings.

## Features

- Gmail ingest, optionally limited to one label; an email is marked handled only after all its items are done.
- Paper receipts: upload a photo or PDF from the app, or send it to a Telegram bot (your own, or one shared bot
  serving many instances); same pipeline as email.
- Recipes validated by a schema, regex run through RE2 only; AI fallback (Anthropic, OpenAI, Gemini or SSH agent).
- Filing to Dropbox or Google Drive (one at a time, chosen in Settings) with configurable folder and filename templates; never overwrites existing files.
- Morning expense hand-off with duplicate and personal-vendor safeguards.
- Optional private side (off by default): private documents (a personal vendor's, or ones moved by hand) are filed under
  their own base folder with their own categories and never sent to accounting. The private side is its own section
  of the app (a business/private switch, its own menu and colours): a searchable home, and "my things" — one card per
  purchase (model, store, date, price, warranty end) made from documents in equipment categories, business ones included;
  and insurance — policies by subject (in force on top, older ones beneath), read from insurance papers (by
  simple patterns, then by the AI when one is set up, scans included), with a notification a month before a policy or a warranty ends.
- Optional accountant packages, for a business whose accounting program has no API: pick a period (a two-month VAT
  period, a year, or any dates) and the app fills a cloud folder with that period's PDFs and an Excel summary. Share the
  parent folder with the accountant once; each document goes into one package only, and late arrivals are marked.
- Secrets encrypted at rest (AES-256-GCM); never returned by any HTTP response.
- One container, SQLite in a volume, `GET /healthz` for health checks.

## Quick start (Docker)

```sh
cp .env.example .env     # set APP_PASSWORD, ADMIN_EMAIL, SECRET_KEY (openssl rand -hex 32), PUBLIC_URL, ...
cp deploy/docker-compose.example.yml docker-compose.yml
docker compose up -d --build
```

Note: the app must be reached over HTTPS (set `PUBLIC_URL` to an `https://` URL, e.g. via a Cloudflare Tunnel). The container runs in production mode, so the login cookie is Secure and login silently fails over plain http; `http://localhost` works in most browsers except Safari.

Then open `PUBLIC_URL`, log in as `ADMIN_EMAIL` (default `admin`) with `APP_PASSWORD`, and connect Gmail and your cloud storage (Dropbox or Google Drive) in Settings.
Full instructions (Google OAuth client, Dropbox app or Google Drive, Morning, AI agent, Cloudflare Access):
[docs/SETUP.md](docs/SETUP.md).

## Development

```sh
npm install
npm test && npm run lint && npm run build
npm run dev          # API on :3100
npm run dev:ui       # Vite on :5173, proxies /api
```

To test against real Gmail, Dropbox, an AI provider and Morning's sandbox on your machine, see
[docs/LOCAL.md](docs/LOCAL.md) (`npm run local:check`, then `npm run local`).

## License

MIT (see [LICENSE](LICENSE)).

## Web UI

Hebrew RTL React app (`src/`, Vite + Tailwind). `npm run build` writes `dist/`; with `NODE_ENV=production`
(`npm start`) the server serves it, with an `index.html` fallback for client routes (`/api/*` always stays JSON).
For UI work: run the API (`npm run dev`) and `npm run dev:ui` (Vite on :5173, proxies `/api`).

### Demo with synthetic data

```sh
SECRET_KEY=any-demo-key APP_PASSWORD=demo PORT=3180 npm run demo   # build, seed ./data-demo, serve on :3180
```

Log in as `admin` with the `APP_PASSWORD` you set. `scripts/seed-demo.ts` recreates `./data-demo/app.db` (it refuses any folder
whose name lacks "demo") with invented vendors, items in every state, a missed-by-label row and an ingest failure.
The Gmail/Dropbox tokens it stores are fake, so filing fails with a storage error; that is expected.

### Landing page and public demo

Signed-out visitors get a landing page at `/` (also at `/welcome` for anyone; `src/landing/`), with the login at `/login`.
`/demo` is the real app with no login and no server: `src/demo/mock.ts` answers every API call in the browser from
`src/demo/snapshot.json`, and decisions made there live only until the page is reloaded. To refresh the snapshot after
changing the seed or the API, run the demo server (above) and then:

```sh
DEMO_URL=http://localhost:3180 DEMO_PASSWORD=demo npm run snapshot:demo
```
