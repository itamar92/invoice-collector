# Local environment with real accounts

Run the app on your own machine against real Gmail, real Dropbox (or Google Drive), a real AI provider and
Morning's **sandbox**. It is the full production server (built UI, background worker) on `http://localhost:3100`.
For UI work without real accounts use the demo instead (`npm run demo`, see the README).

```sh
npm install
npm run local:check   # what is set up, what is missing, the redirect URIs to register
npm run local         # build the UI and serve everything on http://localhost:3100
```

Use Chrome or Firefox: the server runs in production mode, so the login cookie is Secure. Browsers accept that on
`http://localhost`, except Safari.

## 1. `.env`

Copy `.env.example` to `.env` and set at least:

| Variable | Local value |
|---|---|
| `APP_PASSWORD` | 12+ characters; with `ADMIN_EMAIL` (default `admin`) it is your login |
| `SECRET_KEY` | `openssl rand -hex 32`; keep it, or every stored connection must be redone |
| `API_TOKEN` | `openssl rand -hex 32` |
| `PUBLIC_URL` | `http://localhost:3100` (no trailing slash) |
| `PORT` | `3100` |
| `DATA_DIR` | `./data`, or a folder outside Dropbox (see below) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the Google OAuth client (section 2) |
| `DROPBOX_APP_KEY` | the Dropbox app key (section 3) |
| `MORNING_GATEWAY_URL`, `MORNING_UPLOAD_URL`, `GREEN_INVOICE_BASE_URL` | the sandbox hosts (section 4) |

`.env` is git-ignored. Never commit it.

**Where the data lives.** If the repo sits in a Dropbox folder, `./data` does too, and Dropbox syncing a live
SQLite file can corrupt it. Prefer e.g. `DATA_DIR=$HOME/.invoice-collector-local` (stop the app, then move the
folder's contents there to keep what you have).

## 2. Google (Gmail, and Drive if you file there)

In the [Google Cloud Console](https://console.cloud.google.com/), on the project's OAuth client (type Web
application), add this **Authorized redirect URI**:

```
http://localhost:3100/api/oauth/google/callback
```

A client can hold the production URI and the local one at the same time. Enable the Gmail API (and the Drive API
for Drive). If the consent screen is in testing mode, add your Google address as a test user. Refresh tokens then
expire after 7 days: reconnect in Settings when Gmail stops.

**Keep the real mailbox safe.** The worker reads every matching email of the current year and adds a "handled"
label to each it finishes. Set a Gmail label in Settings (e.g. one a filter applies to a few test invoices), so it
reads only those. `local:check` warns when no label is set.

**Running the deployed instance too.** Both read the same mailbox. Whichever instance gets to an email first labels
it handled, and the other skips it. Use a separate label for local testing if you need both to see everything.

## 3. Dropbox

The cleanest setup is a **second Dropbox app** for testing (App Console, Scoped access, App folder), so local
filings land in `Dropbox/Apps/<test app name>` and never mix with the real archive. Its permissions:
`files.content.write`, `files.metadata.read`, `files.content.read`. On its Settings tab add the redirect URI:

```
http://localhost:3100/api/oauth/dropbox/callback
```

Put that app's key in `DROPBOX_APP_KEY`. Reusing the production app also works (add the localhost redirect URI to
it). In that case set a distinct storage root in Settings, such as `/test/invoice-collector`.

## 4. Morning sandbox

Morning keeps a separate sandbox with its own accounts and keys.

1. Sign up for a sandbox account (Morning's developer docs, <https://developers.morning.co>), and create an API key
   there (id and secret). Production keys do not work in the sandbox.
2. Point the app at the sandbox in `.env` (all three, or none):

   ```sh
   MORNING_GATEWAY_URL=https://api.sandbox.morning.dev
   MORNING_UPLOAD_URL=https://api.sandbox.d.greeninvoice.co.il
   GREEN_INVOICE_BASE_URL=https://sandbox.d.greeninvoice.co.il/api/v1
   ```

3. Restart, then in Settings, Accounting, choose the API mode and enter the sandbox id and secret.

Remove the three lines to use the real Morning account. Any document finished after that is sent to your real
books. `local:check` says which one is in use.

## 5. AI provider

In Settings, AI, choose Anthropic, OpenAI or Gemini and paste an API key. It is stored encrypted in your local
database. A separate key for local testing makes its cost easy to tell apart (and easy to revoke). Token use and cost
are shown in the same section.

## 6. First run

1. `npm run local:check`, then fix every FAIL that concerns `.env`.
2. `npm run local`, open <http://localhost:3100>, and log in.
3. Settings: connect Gmail and Dropbox, set the Gmail label, the storage root, the AI key and Morning.
4. `npm run local:check` again: every line should now be ok.
5. Label a test invoice in Gmail and press "run now" in the menu (or wait for the worker's next pass).

The Claude desktop app's preview can also start it: `.claude/launch.json`, configuration `invoice-collector-local`.

## Troubleshooting

- `redirect_uri_mismatch`: the registered URI must be exactly `http://localhost:3100/api/oauth/<provider>/callback`
  (http, `localhost` rather than `127.0.0.1`, the same port).
- Login seems to work, then returns to the login page: you are on Safari, or on `127.0.0.1`. Use
  `http://localhost:3100` in Chrome or Firefox.
- Morning "credentials rejected": production keys used against the sandbox, or the reverse.
- Changed `SECRET_KEY`: stored tokens cannot be decrypted. Reconnect everything in Settings.
