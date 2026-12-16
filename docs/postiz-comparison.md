# Postiz and PulseGrid: comparison and merge plan (16 December 2026)

Source read: `C:\SACHIN\postiz-app` (commit 1a298a3). Postiz was **read, not run**: it needs Docker, Redis and Temporal, which this PC does not have. Feature rows come from its file names and code searches, so treat "not found" as "not found in a search".

## Two facts that shape the decision

**License: AGPL-3.0.** You may host it, release it and charge for it. You must offer every user of your hosted app the source of your version, including your changes and any PulseGrid code merged into it. It cannot become closed source. The license gives no right to the Postiz name or logo, so rebrand it. Ask a lawyer before a commercial launch.

**"Working and tested".** It is a widely used product, but the repository has **no automated test files**, and its build workflow only installs and builds. You would be relying on their users as the test. PulseGrid has 64 tests but has never talked to a real platform.

## Platforms

Postiz has 37 provider files (about 33 networks). It covers **every** network PulseGrid has. It adds Discord, Slack, Dribbble, Farcaster, Hashnode, Kick, Lemmy, Listmonk, MeWe, Moltbook, Nostr, Skool, Twitch, VK, Whop, WordPress, and second variants for Instagram, LinkedIn pages, Mastodon and TikTok.

## Features

| Feature | Postiz | PulseGrid |
|---|---|---|
| Schedule, calendar, media library, teams | Yes | Yes |
| Analytics | Yes, on about 10 providers | Basic |
| AI assistant chat, image and video generation, video clipping | Yes | No (MCP tools only) |
| Automations, auto-post from feeds, "plugs" (auto actions on engagement) | Yes | No |
| Public API, SDK, MCP, webhooks | Yes | Yes |
| Third-party tools (HeyGen, HubSpot, ReelFarm), short links, signatures, sets | Yes | No |
| Billing | Yes (Stripe) | Written, never run |
| Languages | 16 | English |
| Browser extension | Yes | Yes, never loaded |
| Comment inbox and replies | TikTok only found | Yes |
| Approval before publishing | Not found | Yes |
| Limits for AI agents (draft only, caps, kill switch) | Not found | Yes |
| Edit or delete a published post on the platform | Not found | Yes, untested live |
| Polls, platform-held scheduling | Not found | Yes, untested live |
| Passkeys, two-factor | Not found | Yes |
| Phone app | Not in this repository | Yes, never run on a device |
| Personal profiles with no API (assisted) | Not found | Yes |

## Hosting

| | Postiz | PulseGrid |
|---|---|---|
| Services | App, PostgreSQL, Redis, Temporal with its own PostgreSQL and Elasticsearch | App and PostgreSQL |
| Server size | Larger | Small |
| Stack | NestJS, Next/React, Prisma, pnpm | Fastify, React, npm |

The two are built differently, so code cannot be copied across file for file.

## Decision (16 December 2026): stay closed source

PulseGrid does **not** copy Postiz code, because that would put it under AGPL-3.0. Features are written here from each platform's public documentation. Do not paste code from the Postiz repository into this one.

Added since the comparison above, tested against faked platforms only:

- Discord, Slack, WordPress, Lemmy and Hashnode.
- Auto-posting from RSS and Atom feeds (drafts by default).
- Signatures and saved channel sets (web app; not in the phone app).

Added next, also tested against faked services only:

- VK, Listmonk, Moltbook, Whop, Farcaster (through Neynar), Nostr, Kick, Twitch, Dribbble. Skool and MeWe are assisted (a person posts), having no open API.
- Automations: comment, repost, cross-post or notify when a post reaches a number.
- Short links (Dub, Short.io), HeyGen video, HubSpot blog posts to drafts, ReelFarm video import.
- Analytics: comparison with the previous period, per account, per content type, time heatmap, every post.

Check before relying on them: the Moltbook field names come from a third-party tutorial; Kick and VK user lookups, VK photo upload, the Farcaster, Dub, Short.io and HubSpot calls were written without reading their current reference pages.

Still missing compared with Postiz: built-in AI chat, image and video generation, clipping, and translations. Its automations and analytics were not compared item by item.

## What only you can do

A server and domain, developer apps and reviews for each platform, payment and email accounts, the new name's trademark check.
