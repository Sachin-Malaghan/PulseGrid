# PulseGrid

Write once, post everywhere: scheduling and publishing to social platforms from a web app, phone app, REST API, command line and AI agents (MCP). "PulseGrid" is a working name and has not been cleared for trademark or domain.

## Run it on your computer

Needs Node 22.12 or newer. No Docker, Postgres or Redis: an embedded Postgres (PGlite) is used when `DATABASE_URL` is not set.

```
npm install
npm run build
npm start
```

Open http://localhost:4000. Sign in with any email address; with no mail server configured, the code is printed in the server window. Connect the **Sandbox (test)** account to try publishing without any platform keys.

While changing the web app: `npm run dev` in one window, `npm run dev:web` in another, then open http://localhost:5173. The production server lists the built web files when it starts, so restart it after `npm run build`.

```
npm run typecheck
npm test
```

## Layout

| Path | What it is |
|---|---|
| `apps/api` | Server: sign-in and OAuth server, REST `/api/v1`, MCP `/mcp`, publishing worker, platform adapters |
| `apps/web` | React web app (installable) |
| `apps/mobile` | Expo phone app (install separately: `cd apps/mobile && npm install`) |
| `apps/extension` | Browser extension for assisted publishing (load unpacked) |
| `packages/shared` | Platform rules and request schemas used by server and web |
| `packages/sdk`, `packages/sdk-python` | TypeScript and Python clients |
| `packages/cli` | Command line |
| `packages/mcp-stdio` | Connects stdio-only AI clients to the MCP server |
| `deploy/`, `Dockerfile`, `docker-compose.yml` | Single-server deployment |

API description: `/openapi.json`. See [docs/runbooks.md](docs/runbooks.md) to deploy and operate, and [docs/status.md](docs/status.md) for what is verified, what differs from the design and what only you can do.

## Phone app

Set `expo.extra.apiUrl` in `apps/mobile/app.json` to your server (a phone cannot reach your computer's `localhost`), then `npx expo run:android` or `npx expo run:ios`. Sign-in uses the `pulsegrid://` link, so it needs a development build rather than Expo Go. Push notifications need an EAS project id.

## Browser extension

Chrome or Edge: Extensions, Developer mode, Load unpacked, choose `apps/extension`. Enter your server address and an API key with read access. It fills the text box you are on; you click Post yourself.
