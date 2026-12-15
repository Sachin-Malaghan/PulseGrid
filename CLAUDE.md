# PulseGrid: notes for coding agents

TypeScript monorepo. Server code runs straight from source with tsx; `tsc` only checks types. Before finishing a change run `npm run typecheck` and `npm test`.

## Rules that must keep holding

- **Every query is scoped by workspace.** A new table with tenant data carries `workspace_id`, and a new endpoint gets a cross-workspace test.
- **One policy path for publishing.** Web, REST, CLI and MCP all go through `modules/posts.ts` and `modules/policy.ts`. Never add a second way to publish.
- **Agents default to draft-only.** Autonomy, scopes, caps and the kill switch are enforced on the server, never in a client.
- **No unofficial platform automation.** Official APIs only; personal profiles use assisted publishing. No scraping, no stored platform passwords for browser login.
- **Never publish twice.** A send whose outcome is unknown (`ambiguous`) is not retried automatically; it asks the person.
- **Secrets are encrypted** with `ctx.vault` and never returned by any endpoint or logged.
- **Outbound requests to user-supplied addresses** use `safeFetch` (`lib/net.ts`).
- **Time** comes from `ctx.now()`, so tests can move the clock.
- Platform limits live in `packages/shared/src/platforms.ts`, not in screens or adapters.

## Where things are

`apps/api/src/app.ts` wires HTTP; `routes/api.ts` is the REST surface; `modules/` holds behaviour; `modules/adapters/` one file per platform family; `db/schema.sql` is migration 1. Schema changes after a real deployment need a numbered migration in `db/db.ts`; editing `schema.sql` alone does not change an existing database.

Adding a platform: capabilities in `platforms.ts`, an adapter, its keys in `.env.example`, and a contract test in `apps/api/test/adapters.test.ts`.
