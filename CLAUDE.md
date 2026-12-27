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

## Post model

A post is one or more **segments** (`post_segments`, `segment_media` with alt text); more than one is a thread. `posts.base_text` mirrors the first. Each target keeps per-part progress in `post_target_segments`, each with its own idempotency key, so a resume never resends a published part. Some published parts and then a failure is `partial`. An account's own text replaces the whole thread; a first comment is sent as a reply. Read segments through `modules/segments.ts`.

## Capability matrix

From `capabilitiesFor()` in `packages/shared/src/threads.ts`; screens and the publisher must use it.

| Platform | Thread (max parts) | First comment | Alt text | Default daily quota |
|---|---|---|---|---|
| X | 25 | yes | yes | none |
| Threads | 25 | yes | no | 250 per account |
| Bluesky | 50 | yes | yes | none |
| Mastodon | 50 | yes | yes | none |
| LinkedIn | no | yes (comment) | yes | none |
| Instagram | no | yes (comment) | no | 100 per account |
| YouTube | no | yes (comment) | no | 100 per project |
| Facebook | no | yes (comment) | no | none |
| Others | no | no | no | none |

Polls, special post types, platform-held scheduling and which platforms allow edit or delete are in the same file. Edit, delete and comment calls live in `modules/adapters/actions.ts`; `modules/published.ts` is the only way to change what is already out, and it is for people only.

Quotas are unverified defaults; override with `QUOTA_<PLATFORM>_PER_DAY`. What is not built is listed in `docs/update-checklist.md`.

## Videos

`modules/videos.ts` makes narrated cartoon videos step by step (topic, research, script, check, drawings, review, voice, film) and saves each step in `videos.work`, so a stop or a used-up allowance resumes. It runs on its own worker loop with a lease, one at a time, never in the queue. Rules:

- Free services only: Gemini models with a free plan (`video/gemini.ts`), each workspace's own key, stored in `workspace_tools`. Do not add a paid model without a visible price and an off-by-default switch.
- Every drawing goes through `cleanSvg`; it may come from a model or an outside assistant and must not load anything.
- Sources come only from the search's own citations. A video without sources is never posted without a person.
- A plan (`video_series`) is a genre, times and an optional total. `slots()` is the only place that works out its times; the calendar (`/videos/planned`) and the planner both use it.
- `GEMINI_API_KEY` is an optional key for the whole site. Workspaces using it get a fair share (4 a day).
- `video/example.ts` is our own art, and the quality example given to the drawing agent.

## Where things are

`apps/api/src/app.ts` wires HTTP; `routes/api.ts` is the REST surface; `modules/` holds behaviour; `modules/adapters/` one file per platform family; `db/schema.sql` is migration 1. Schema changes after a real deployment need a numbered migration in `db/db.ts`; editing `schema.sql` alone does not change an existing database.

Adding a platform: capabilities in `platforms.ts`, an adapter, its keys in `.env.example`, and a contract test in `apps/api/test/adapters.test.ts`.
