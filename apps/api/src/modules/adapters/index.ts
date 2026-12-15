// Adapter registry: one independently selectable plug-in per platform.
import type { PlatformId } from '@pulsegrid/shared';
import type { Ctx } from '../../context.ts';
import { bluesky, mastodon, telegram } from './open.ts';
import { linkedin, xTwitter } from './professional.ts';
import { googleBusiness, youtube } from './google.ts';
import { facebook, instagram, threads } from './meta.ts';
import { assisted, pinterest, reddit, sandbox, tiktok, tumblr } from './more.ts';
import type { AdapterEnv, PlatformAdapter } from './types.ts';

export type Adapters = Record<PlatformId, PlatformAdapter>;

export function createAdapters(ctx: Pick<Ctx, 'fetch' | 'config' | 'now'>, overrides: Partial<AdapterEnv> = {}): Adapters {
  const env: AdapterEnv = {
    fetch: ctx.fetch, now: ctx.now, sleep: ms => new Promise(r => setTimeout(r, ms)),
    env: { ...ctx.config.env_, ENABLE_SANDBOX: String(ctx.config.enableSandbox) }, ...overrides,
  };
  return {
    bluesky: bluesky(env), telegram: telegram(env), linkedin: linkedin(env), x: xTwitter(env), youtube: youtube(env),
    facebook: facebook(env), instagram: instagram(env), threads: threads(env), tiktok: tiktok(env), pinterest: pinterest(env),
    reddit: reddit(env), mastodon: mastodon(env), googlebusiness: googleBusiness(env), tumblr: tumblr(env),
    assisted: assisted(), sandbox: sandbox(env),
  };
}
