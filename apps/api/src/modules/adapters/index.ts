// Adapter registry: one independently selectable plug-in per platform.
import type { PlatformId } from '@pulsegrid/shared';
import type { Ctx } from '../../context.ts';
import { bluesky, mastodon, telegram } from './open.ts';
import { linkedin, xTwitter } from './professional.ts';
import { googleBusiness, youtube } from './google.ts';
import { facebook, instagram, threads } from './meta.ts';
import { assisted, pinterest, reddit, sandbox, tiktok, tumblr } from './more.ts';
import type { AdapterEnv, PlatformAdapter } from './types.ts';
import { devto, medium } from './blogs.ts';
import { actionsFor } from './actions.ts';
import { discord, hashnode, lemmy, slack, wordpress } from './community.ts';
import { dribbble, farcaster, kick, listmonk, moltbook, nostr, twitch, vk, whop } from './networks.ts';

export type Adapters = Record<PlatformId, PlatformAdapter>;

export function createAdapters(ctx: Pick<Ctx, 'fetch' | 'config' | 'now'>, overrides: Partial<AdapterEnv> = {}): Adapters {
  const env: AdapterEnv = {
    fetch: ctx.fetch, now: ctx.now, sleep: ms => new Promise(r => setTimeout(r, ms)),
    env: { ...ctx.config.env_, ENABLE_SANDBOX: String(ctx.config.enableSandbox) }, ...overrides,
  };
  const adapters: Adapters = {
    bluesky: bluesky(env), telegram: telegram(env), linkedin: linkedin(env), x: xTwitter(env), youtube: youtube(env),
    facebook: facebook(env), instagram: instagram(env), threads: threads(env), tiktok: tiktok(env), pinterest: pinterest(env),
    reddit: reddit(env), mastodon: mastodon(env), googlebusiness: googleBusiness(env), tumblr: tumblr(env),
    medium: medium(env), devto: devto(env), discord: discord(env), slack: slack(env), wordpress: wordpress(env), lemmy: lemmy(env), hashnode: hashnode(env), vk: vk(env), listmonk: listmonk(env), moltbook: moltbook(env), whop: whop(env), farcaster: farcaster(env), nostr: nostr(env),
    kick: kick(env), twitch: twitch(env), dribbble: dribbble(env),
    skool: { ...assisted(), platform: 'skool' }, mewe: { ...assisted(), platform: 'mewe' }, assisted: assisted(), sandbox: sandbox(env),
  };
  for (const [platform, actions] of Object.entries(actionsFor(env))) Object.assign(adapters[platform as PlatformId], actions);
  return adapters;
}
