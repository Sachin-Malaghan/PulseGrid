# Update checklist: website and mobile app (16 December 2026)

Source: "Update Checklist: Website and Mobile App", built from the checklist itself because `social-poster-posting-gaps-update.md` was not on this PC.

Legend: **Done** built and tested here. **Partly** see the note. **No** not built.

## Verification

- `npm run typecheck`, `npm test`, the web build and the phone app's type check pass.
- Tested in a browser on the **sandbox** account: auto-split, publishing a thread, a part failing, Resume, pre-flight checks, quota screen.
- **No real platform has been called.** The phone app has not run on a device. Threads on X, Threads, Bluesky and Mastodon, and Medium and DEV, are written against their documented APIs and have never talked to them.

## P0

| Item | State | Note |
|---|---|---|
| Database: new post_targets and social_accounts columns, segment tables, quota_usage, backfill | Done | Migration `002_threads.sql` |
| `capabilities()`, `quotaCost()`, `preflight()` | Partly | Capabilities are one shared function (`capabilitiesFor`). Only Medium and DEV have their own live `preflight`; other platforms get the general checks. Every post costs 1 quota unit |
| `publishThread()` for X, Threads, Bluesky, Mastodon | Done, untested live | One loop in the publisher; adapters take `replyTo` |
| Thread order, per-part idempotency, partial status, resume | Done | A 5-part thread failing at part 3 resumes with 3 to 5 only |
| Auto-split, offered and never silent | Done | |
| Quota service, block or reschedule, 70% and 90% alerts | Partly | Alerts are a `quota.threshold` webhook event. The day resets at 00:00 UTC (05:30 IST); real platforms use their own windows |
| Pre-flight at connect and before each publish | Done | Also on Re-check |
| Alt text on media | Done | Sent to X, Bluesky, Mastodon, LinkedIn |
| API: segments, per-target fields, validate, capabilities, preflight, quotas, resume | Done | Old `text` clients still work. OpenAPI lists the new paths |
| MCP: segments, alt text, first comment, get_capabilities, get_quota, split_into_thread, resume_thread | Done | No polls |
| Web: content type per account, thread editor with drag and keyboard reorder, auto-split, alt text, quota hint | Done | The content type is shown, not chosen: only "single" and "thread" exist |
| Web: per-part status and Resume, pre-flight checklist, quota bars in IST | Done | |
| First comment | Done | See below |
| Phone: thread editor, auto-split, alt text, resume, pre-flight list, quota warning, offline draft | Partly | Cards instead of a bottom sheet; pre-flight list is under Settings with no deep links |
| Tests: split, validation, quota, idempotency, 3-of-5 resume | Done | `apps/api/test/threads.test.ts` |
| Tests: end to end to X, Bluesky and LinkedIn | No | Needs real accounts |
| Tests: accessibility | No | Controls are labelled; no automated test |
| Privacy policy and terms pages | Partly | `/privacy.html` and `/terms.html` are **drafts**: add legal name, contact and date, and get them reviewed |
| Websites from the reel | Done | Below |

## P1 and P2

Built the same day. **None has been tried against a real platform.**

| Item | State | Note |
|---|---|---|
| First comment on LinkedIn, Facebook, Instagram, YouTube | Done | A failed comment leaves the post 'partial' and can be resumed |
| Full account check before each publish | Done | Stops sample, signed-out and unconfigured accounts; a platform that is only slow is left to the normal retry |
| Edit a published post | Done | Mastodon, LinkedIn, Facebook, YouTube (description), Telegram, Reddit, DEV. Other platforms have no edit API or no adapter for it |
| Delete from the platform | Done | All except Instagram, DEV, TikTok, Medium, Google Business |
| Edit and delete for AI assistants | No | Deliberately people only; an approval step would be needed first |
| Polls | Done | X, Mastodon, Threads, LinkedIn, Telegram. Telegram polls stay open |
| Stories and reels | Done | Instagram stories and reels; Facebook image stories. Facebook reels and video stories are not built |
| YouTube Shorts | Partly | Same upload as a video; shape and length are not checked |
| Native scheduling | Done | YouTube and Facebook. A held post must be deleted from the platform before it can be changed or cancelled |
| Image crop with focal point | Done | 1:1, 4:5, 9:16, 16:9, on the website |
| Video cover | Partly | Instagram reel cover by time in seconds; YouTube thumbnail by media ID. No frame picker (no ffmpeg here) |
| Public URL for Instagram | Done | Signed address that expires after 6 hours |
| Phone: long-press and drag reorder, poll, post type, first comment, platform scheduling, delete | Done, untested on a phone | Up and Down buttons stay for accessibility. No crop or edit on the phone |
| Phone: resumable uploads, pinch crop, camera-first video, share-sheet stories | No | Need native modules and a device |

## Websites from the reel

Reel by garoono. Only what appears on screen was read; anything only spoken was not.

| Website | Official API | Category | Priority | State |
|---|---|---|---|---|
| X | Yes, paid tier | Full adapter | P0 | Already supported; threads added |
| Threads | Yes, needs Meta review | Apply first | P0 | Already supported; threads added |
| LinkedIn | Yes, needs product approval | Apply first | P0 | Already supported |
| Bluesky | Yes, open | Full adapter | P0 | Already supported; threads and alt text added |
| Medium | Closed to new tokens | Assisted publishing | P2 | Adapter added for people who already have a token |
| DEV (dev.to), added as a suggestion | Yes, personal key | Full adapter | P1 | Added |

TikTok appears only as a document title on the creator's own site; it is already supported. That site is not a posting platform.

## Only you can do these

None of these can be finished by code, and the reviews take weeks.

1. Google Cloud project, YouTube Data API, audit and quota form (until audited, uploads stay private).
2. Meta developer app: Instagram, Facebook Pages and Threads permissions, demo video.
3. TikTok Content Posting API and LinkedIn product applications.
4. Check the X API tier and price. Create a Telegram bot with BotFather (minutes, no review).
5. Finish the privacy policy and terms and publish them on a real domain.
6. Check current limits before trusting them: thread lengths, daily quotas (override with `QUOTA_<PLATFORM>_PER_DAY`), poll and edit rules, Reddit and Tumblr terms.

## Suggested order from here

1. Deploy to a domain, publish the legal pages, submit the reviews.
2. Test one real thread on Bluesky and Mastodon (no approval needed).
3. Try edit, delete, polls and stories on each platform as approvals arrive.
4. Phone app on a real device.
