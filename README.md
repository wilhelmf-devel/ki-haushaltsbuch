**English** | [Deutsch](README.de.md)

# KI-Haushaltsbuch

> ⚠️ **Work in progress.** This is a personal side project, actively developed but not production-ready. Expect rough edges.

A self-hosted personal budget tracker as a Progressive Web App (PWA). Take a photo of a receipt with your phone — the app uses AI to automatically extract every line item and categorize it. See exactly where your money goes, not just "Groceries" but "Wine", "Vegetables", "Meat".

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" width="270" alt="Dashboard – spending by category">
  <img src="docs/screenshots/receipts-list.jpg" width="270" alt="Receipts list">
  <img src="docs/screenshots/capture.jpg" width="270" alt="Capture – photo upload">
</p>

*Dashboard with category breakdown · Receipt list with AI-extracted line items · Photo capture with instant upload*

## Features

- 📷 **Scan receipts** — photo, PDF, HEIC all supported
- 🤖 **AI extraction** — Gemini 3.5 Flash-Lite reads store name, date, and every line item
- 🏷️ **Auto-categorization** — items are mapped to your category list automatically
- 📊 **Dashboard** — spending by category (pie chart) and month-over-month (bar chart)
- ✈️ **Multi-tenant** — separate books for different countries or contexts (e.g. Germany / Spain)
- 📥 **Export** — CSV and Excel download
- 📱 **PWA** — installable on iPhone and Android, works offline with upload queue
- 🌙 **Dark mode** — follows system preference
- 🔐 **Optional auth** — reverse-proxy-based user management with per-tenant access control

## Language, currency & date format

The app is built for German-speaking users with receipts from Europe. These assumptions are fixed and not configurable:

- **German everywhere** — the UI, the category names and the extracted line items are German. Item descriptions on foreign receipts are translated to German by the AI.
- **Euro only** — all amounts are treated as EUR. Receipts in other currencies are not converted.
- **Day before month** — receipt dates are read as `DD.MM.YYYY` / `DD/MM/YYYY`. A US receipt dated `12/01/2026` (December 1) is read as January 12.

To catch misread dates, the app checks every date extracted by the AI against the upload date. If it lies more than 1 day in the future or more than 14 days in the past, the app tries swapping day and month. If that does not produce a plausible date either, the receipt is marked *"Datum unsicher – bitte prüfen"* — a future date is replaced with the upload date, an old date is kept. Dates entered manually are never changed.

## Requirements

- Docker & Docker Compose
- A [Google AI Studio](https://aistudio.google.com/) API key (free tier available)

## Quick start

```bash
# 1. Copy config and add your API key
cp .env.example .env
# Edit .env: set GEMINI_API_KEY=...

# 2. Build and run
docker-compose up --build

# 3. Open in browser
# http://localhost:8080
```

On first launch a setup wizard asks you to create your first tenant (e.g. "Germany").

## Security

By default the app has **no authentication**. Anyone who can reach the port can see and modify all data.

| Deployment | Safe? |
|---|---|
| Behind your home router (local network only) | ✅ |
| Behind a VPN | ✅ |
| Behind a reverse proxy with authentication | ✅ |
| Direct exposure to the public internet | ❌ |

### Optional: Reverse-proxy authentication

The app supports an optional authentication layer that integrates with any reverse proxy (nginx, Traefik, Caddy …). When enabled, the proxy handles login and forwards the username via a configurable HTTP header.

To activate, set in `.env`:
```
AUTH_HEADER=X-Forwarded-User
AUTH_ADMINS=alice,bob
```

- When `AUTH_HEADER` is set, requests without that header receive `403 Forbidden`.
- Users only see the tenants assigned to them.
- Admins (listed in `AUTH_ADMINS`) have access to a user management page to assign tenants to users.
- New users can create their own tenant on first login.
- **When `AUTH_HEADER` is not set**, the app behaves exactly as before — no access control.

#### Login proxies and the installed PWA

If your proxy uses a login flow with redirects (e.g. oauth2-proxy, Authelia, Authentik in front of an OIDC provider), a few things matter once the app is installed on a phone's home screen:

- **`/api/` must answer `401`/`403` when the session has expired, not redirect to the login page.** `fetch()` follows the redirect to the identity provider, fails on CORS, and the app can only show "Verbindung fehlgeschlagen" ("connection failed"). With a plain `401`/`403` the app shows its own "Sitzung abgelaufen" ("session expired") overlay with a login button. Redirecting page loads (`/`, static files) to the login page is fine. With Traefik, for example, use a separate router for `PathPrefix(/api/)` without the error/redirect middleware.
- **The login overlay opens `/oauth2/sign_in?rd=<app URL>`** on the app's own host. That path has to reach your login proxy without authentication in front of it. oauth2-proxy serves it as is; with other proxies, add a redirect from that path to your login URL.
- **Expect parallel logins.** Once the session has expired, background requests (service worker update, `manifest.json`, icons) each hit the proxy and may each start a login flow. Proxies that keep a single CSRF cookie then reject the login with `400`. With oauth2-proxy, set `--cookie-csrf-per-request=true`.
- **The home-screen app has its own cookie jar on iOS.** Logging in through Safari does not log in the installed app; it has to log in through its own overlay.
- **Use a long session lifetime** (days, not hours), so the installed app doesn't ask for a login every time it is opened.

## AI providers

Three providers are supported. Select the active provider in `.env` or in the app under **Settings**.
Keys can be set in `.env` or in the app (`.env` takes precedence).

### Gemini (default — recommended)
Get a key at [Google AI Studio](https://aistudio.google.com/) — free tier is sufficient for personal use.
```
GEMINI_API_KEY=your-key-here
AI_PROVIDER=gemini
# Optional: GEMINI_MODEL=gemini-3.5-flash-lite  (default)
```

### Claude
Get a key at [Anthropic Console](https://console.anthropic.com/).
```
ANTHROPIC_API_KEY=your-key-here
AI_PROVIDER=claude
# Optional: CLAUDE_MODEL=claude-haiku-5-5  (default)
```

### OpenAI
Get a key at [OpenAI Platform](https://platform.openai.com/api-keys).
```
OPENAI_API_KEY=your-key-here
AI_PROVIDER=openai
# Optional: OPENAI_MODEL=gpt-6-luna  (default)
```

## QR receipt import (experimental)

Some shops show a QR code at checkout that links to a digital receipt. The app can fetch the PDF behind that link and run it through the normal PDF import.

**Enable:** Settings → "QR-Bon-Import", or `QR_IMPORT_ENABLED=true` in `.env` (takes precedence). It is off by default. A "QR-Bon" tab then appears on the capture page: scan the code or paste the link, check the host, confirm. Scanning needs HTTPS or `localhost`; pasting a link always works. Import soon after the purchase, because links expire.

**Supported:**
- links that return a PDF directly
- pages with exactly one plausible download link or one simple download form (hidden fields and one button, same host), up to two pages deep

Known working provider: Samuelson (`digitalerbon.net`).

**Not supported:** pages that need JavaScript, a login or any input such as an e-mail address, and pages with several equally plausible downloads. The app does not guess; it reports the provider as unsupported and offers a link to open the receipt yourself.

**Security:** the server only connects to public addresses over HTTPS and checks every redirect, link and form target. Limits: 5 redirects, 20 MB, 60 seconds.

**Add a provider:** for unsupported pages the URL, status, headers (without cookies) and HTML are kept for 30 days in the table `qr_import_failures` in `haushaltsbuch.db`. Treat them as confidential: the URL gives access to the receipt.
1. Save the HTML as `test/fixtures/<provider>.html` and replace receipt IDs and personal data.
2. Add a test for it in `test/bon-abruf.test.js`, following the `digitalerbon.net` one.
3. If it fails, extend the generic rules in `src/services/bon-abruf.js` (usually the word lists at the top).

Run the tests with `npm install && npm test`; they need no network access.

## Data persistence

The SQLite database and uploaded images live in `./data/` on the host (Docker volume). They survive container restarts and rebuilds.

**Backup:** copy `./data/haushaltsbuch.db` and `./data/uploads/`.

## Environment variables

| Variable | Description | Default |
|---|---|---|
| `AI_PROVIDER` | `gemini`, `claude`, or `openai` | `gemini` |
| `GEMINI_API_KEY` | Google AI Studio key | — |
| `ANTHROPIC_API_KEY` | Anthropic key | — |
| `OPENAI_API_KEY` | OpenAI key | — |
| `GEMINI_MODEL` | Override Gemini model | `gemini-3.5-flash-lite` |
| `CLAUDE_MODEL` | Override Claude model | `claude-haiku-5-5` |
| `OPENAI_MODEL` | Override OpenAI model | `gpt-6-luna` |
| `AUTH_HEADER` | HTTP header carrying the username (enables auth) | — |
| `AUTH_ADMINS` | Comma-separated list of admin usernames | — |
| `PORT` | HTTP port inside container | `3000` |
| `TZ` | Timezone | `Europe/Berlin` |
| `UPLOAD_MAX_MB` | Max upload file size | `25` |
| `WORKER_INTERVAL_SEC` | AI worker polling interval | `10` |
| `QR_IMPORT_ENABLED` | Experimental [QR receipt import](#qr-receipt-import-experimental) (`true`/`false`) | — (app setting, off) |

## Install as PWA

- **iOS**: Safari → Share → "Add to Home Screen"
- **Android**: Chrome → Menu → "Install app"

Running behind a login proxy? See [Login proxies and the installed PWA](#login-proxies-and-the-installed-pwa).

## Architecture overview

```
Upload → HTTP 202 (instant)
              ↓
       SQLite job queue
              ↓  (worker polls every 10s)
       AI OCR job → AI categorization job
              ↓
       Receipt + line items stored in SQLite
```

Single Docker container. No external services. AI calls are the only data leaving your server, plus the receipt link itself if you use the experimental QR import.

## License

[MIT](LICENSE) — feel free to use, fork, and adapt for your own needs.
The bundled QR decoder [jsQR](https://github.com/cozmo/jsQR) is licensed under [Apache-2.0](public/js/vendor/jsQR.LICENSE.txt).

---

*Personal project by Florian Wilhelm · Built with the assistance of [Claude Sonnet 4.6](https://www.anthropic.com/claude)*

*This project is also an experiment: the entire app — architecture, backend, frontend, and Docker setup — was developed in collaboration with Claude, without writing a single line of code manually. It explores what's possible when AI takes on the full implementation from a rough idea.*
