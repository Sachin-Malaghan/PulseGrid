# Status of the first build (December 2026)

## Checked

- `npm test`: 44 tests in 4 files (sign-in, tenant isolation, publishing, policy and autonomy, OAuth and MCP, mobile sign-in, SDK, CLI, stdio bridge, webhooks, five adapter contracts).
- `npm run typecheck` and the web build.
- Web app clicked through in a browser against a running server: email-code sign-in, connecting the sandbox and assisted accounts, publishing with an image, scheduling, dashboard, composer, calendar, analytics, connections, AI & Integrations, a phone-width screen.
- Phone app: type check and an Android JavaScript bundle.
- Server start in production mode from a runtime-only install.

## Not checked

- **No adapter has talked to a real platform.** Expect to fix details when the first real keys are used.
- The phone app has not run on a device or emulator. The browser extension has not been loaded in a browser.
- Docker image, Compose stack, Caddy, backup and restore scripts, CI and deploy workflows: written, never run.
- Against a real Postgres server (tests use embedded PGlite, so `SKIP LOCKED` under several workers is unexercised), S3 storage, SMTP, ClamAV, ffmpeg, Razorpay, Stripe, social sign-in providers, SMS.
- Python SDK: written, never run. k6 load script: never run.
- Web screens not clicked through: approvals, inbox, media library, team, billing, settings, passkeys, two-factor, the confirm-it-is-you dialog.
- The installable web app's service worker would not register in the test browser.

## Differences from the design

| Design | Built | Why |
|---|---|---|
| Redis with BullMQ | Job queue and rate limits in Postgres | One less service at this size |
| Keycloak or Ory | `oidc-provider` library inside the API | Certified library, no separate server |
| SAML and SCIM | Not built; generic OpenID Connect sign-in only | Enterprise tier |
| Resumable uploads to object storage | Chunks on local disk, so one API instance | Enough for one server |
| Chunked media over MCP | `upload_media` takes a URL or base64 | |
| Share to the app from other apps | Not built; sharing out of the app works | Needs native code |
| Kubernetes, Kafka, ClickHouse, multi-region | Not built | Later tiers |
| Contract tests for every adapter | Bluesky, X, LinkedIn, Telegram, Mastodon | |

There is no landing page. Privacy and terms pages are drafts. Later changes are tracked in `update-checklist.md`.

## Videos

Built: research, script, fact check, cartoon drawings, voice, captions, music, and daily plans that post to connected accounts after approval or by themselves. Tested with a stand-in for Google AI and real filming. Not yet tried: a real Google AI key, so script, drawing and voice quality from the live models, the size of its free daily allowance, and whether a free key includes web search are unknown. Without a key, only a finished plan can be filmed, in English, on a Windows PC.

## On this development PC

Avast's web shield garbles local HTTP responses on addresses ending in `/mcp` (reproduced with a plain Node server). If an AI client here cannot connect to a local PulseGrid, that is the first thing to check. The tests read only status and headers for the two affected cases.

## Only you can do these

1. Choose the name and clear it (trademark, domain).
2. Get a server and domain, and an email sending service.
3. Register developer apps and pass review: Meta (Facebook, Instagram, Threads), Google (YouTube, Business Profile), LinkedIn, TikTok, Pinterest, Reddit, Tumblr; X needs a paid API plan. Reviews take weeks, so start early. Bluesky, Mastodon and Telegram need no approval.
4. For India SMS codes: DLT registration and an SMS provider.
5. Apple and Google developer accounts for the phone app.
6. Payment provider account and plan IDs before turning billing on; check the prices in `modules/billing.ts`.
7. Privacy policy, terms, and a contact for data requests.
