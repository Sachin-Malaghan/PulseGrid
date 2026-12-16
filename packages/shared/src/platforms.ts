// Platform capability matrix (design §3, §11). One source of truth for the API, web, mobile and MCP.
export const PLATFORM_IDS = [
  'bluesky', 'telegram', 'linkedin', 'x', 'youtube', 'facebook', 'instagram', 'threads',
  'tiktok', 'pinterest', 'reddit', 'mastodon', 'googlebusiness', 'tumblr', 'medium', 'devto', 'discord', 'slack', 'wordpress', 'lemmy', 'hashnode', 'vk', 'listmonk', 'moltbook', 'whop', 'farcaster', 'nostr', 'kick', 'twitch', 'dribbble', 'skool', 'mewe', 'assisted', 'sandbox',
] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

/** Services that cost money to use through their API. Hidden unless SHOW_PAID_SERVICES=true. */
export const PAID_PLATFORMS: PlatformId[] = ['x', 'hashnode'];
export const PAID_TOOLS = ['heygen', 'reelfarm'];

export type ConnectKind = 'oauth' | 'credentials' | 'none';
export type MediaKind = 'image' | 'video';

export interface ConnectField { name: string; label: string; secret?: boolean; placeholder?: string }
export interface OverrideField {
  name: string; label: string; type: 'text' | 'select' | 'boolean'; options?: string[]; required?: boolean;
}

export interface PlatformCapabilities {
  id: PlatformId;
  name: string;
  connect: ConnectKind;
  connectFields?: ConnectField[];
  textLimit: number;
  /** How length is counted: graphemes (Bluesky), X weighted counting, or UTF-16 units. */
  counting: 'graphemes' | 'x' | 'chars';
  media: { maxImages: number; maxVideos: number; mix: boolean; required?: MediaKind | 'any'; maxImageBytes: number; maxVideoBytes: number };
  publish: 'api' | 'assisted';
  inbox: boolean;
  insights: boolean;
  overrides: OverrideField[];
  note?: string;
}

const MB = 1024 * 1024;
const media = (p: Partial<PlatformCapabilities['media']> = {}) =>
  ({ maxImages: 4, maxVideos: 1, mix: false, maxImageBytes: 8 * MB, maxVideoBytes: 512 * MB, ...p });

export const PLATFORMS: Record<PlatformId, PlatformCapabilities> = {
  bluesky: {
    id: 'bluesky', name: 'Bluesky', connect: 'credentials', textLimit: 300, counting: 'graphemes',
    connectFields: [
      { name: 'identifier', label: 'Handle', placeholder: 'you.bsky.social' },
      { name: 'appPassword', label: 'App password', secret: true },
    ],
    media: media({ maxVideos: 0, maxImageBytes: 1_000_000 }), publish: 'api', inbox: true, insights: true, overrides: [],
  },
  telegram: {
    id: 'telegram', name: 'Telegram', connect: 'credentials', textLimit: 4096, counting: 'chars',
    connectFields: [
      { name: 'botToken', label: 'Bot token', secret: true },
      { name: 'chatId', label: 'Channel or group', placeholder: '@mychannel' },
    ],
    media: media({ maxImages: 10, maxVideos: 10, mix: true, maxImageBytes: 10 * MB, maxVideoBytes: 50 * MB }),
    publish: 'api', inbox: true, insights: false, overrides: [{ name: 'silent', label: 'Send silently', type: 'boolean' }],
    note: 'Captions on media are limited to 1024 characters.',
  },
  linkedin: {
    id: 'linkedin', name: 'LinkedIn', connect: 'oauth', textLimit: 3000, counting: 'chars',
    media: media({ maxImages: 9 }), publish: 'api', inbox: false, insights: true,
    overrides: [{ name: 'visibility', label: 'Visibility', type: 'select', options: ['PUBLIC', 'CONNECTIONS'] }],
  },
  x: {
    id: 'x', name: 'X', connect: 'oauth', textLimit: 280, counting: 'x',
    media: media({ maxImageBytes: 5 * MB }), publish: 'api', inbox: true, insights: true, overrides: [],
    note: 'Requires a paid X API tier.',
  },
  youtube: {
    id: 'youtube', name: 'YouTube', connect: 'oauth', textLimit: 5000, counting: 'chars',
    media: media({ maxImages: 0, required: 'video', maxVideoBytes: 2048 * MB }), publish: 'api', inbox: true, insights: true,
    overrides: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'privacy', label: 'Privacy', type: 'select', options: ['public', 'unlisted', 'private'] },
      { name: 'thumbnailMediaId', label: 'Thumbnail media ID', type: 'text' },
    ],
  },
  facebook: {
    id: 'facebook', name: 'Facebook Page', connect: 'oauth', textLimit: 63206, counting: 'chars',
    media: media({ maxImages: 10 }), publish: 'api', inbox: true, insights: true, overrides: [],
    note: 'Requires Meta app review.',
  },
  instagram: {
    id: 'instagram', name: 'Instagram', connect: 'oauth', textLimit: 2200, counting: 'chars',
    media: media({ maxImages: 10, maxVideos: 1, mix: true, required: 'any' }), publish: 'api', inbox: true, insights: true,
    overrides: [{ name: 'coverSeconds', label: 'Reel cover: seconds into the video', type: 'text' }], note: 'Business or Creator accounts only. Media must be reachable on a public URL.',
  },
  threads: {
    id: 'threads', name: 'Threads', connect: 'oauth', textLimit: 500, counting: 'chars',
    media: media({ maxImages: 10, mix: true }), publish: 'api', inbox: true, insights: true, overrides: [],
  },
  tiktok: {
    id: 'tiktok', name: 'TikTok', connect: 'oauth', textLimit: 2200, counting: 'chars',
    media: media({ maxImages: 0, required: 'video' }), publish: 'api', inbox: false, insights: true,
    overrides: [{ name: 'privacy', label: 'Privacy', type: 'select', options: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS'] }],
    note: 'Unaudited apps can only post privately.',
  },
  pinterest: {
    id: 'pinterest', name: 'Pinterest', connect: 'oauth', textLimit: 500, counting: 'chars',
    media: media({ maxImages: 1, maxVideos: 0, required: 'image' }), publish: 'api', inbox: false, insights: true,
    overrides: [
      { name: 'boardId', label: 'Board ID', type: 'text', required: true },
      { name: 'title', label: 'Title', type: 'text' },
      { name: 'link', label: 'Destination link', type: 'text' },
    ],
  },
  reddit: {
    id: 'reddit', name: 'Reddit', connect: 'oauth', textLimit: 40000, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: true, insights: true,
    overrides: [
      { name: 'subreddit', label: 'Subreddit', type: 'text', required: true },
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'link', label: 'Link (makes a link post)', type: 'text' },
    ],
    note: 'Text and link posts only.',
  },
  mastodon: {
    id: 'mastodon', name: 'Mastodon', connect: 'credentials', textLimit: 500, counting: 'chars',
    connectFields: [
      { name: 'instance', label: 'Instance URL', placeholder: 'https://mastodon.social' },
      { name: 'accessToken', label: 'Access token', secret: true },
    ],
    media: media(), publish: 'api', inbox: true, insights: true,
    overrides: [{ name: 'visibility', label: 'Visibility', type: 'select', options: ['public', 'unlisted', 'private'] }],
  },
  googlebusiness: {
    id: 'googlebusiness', name: 'Google Business Profile', connect: 'oauth', textLimit: 1500, counting: 'chars',
    media: media({ maxImages: 1, maxVideos: 0 }), publish: 'api', inbox: true, insights: false,
    overrides: [], note: 'Requires Google API access approval.',
  },
  tumblr: {
    id: 'tumblr', name: 'Tumblr', connect: 'oauth', textLimit: 4096, counting: 'chars',
    media: media({ maxImages: 10, maxVideos: 0 }), publish: 'api', inbox: false, insights: false,
    overrides: [{ name: 'tags', label: 'Tags (comma separated)', type: 'text' }],
  },
  medium: {
    id: 'medium', name: 'Medium', connect: 'credentials', textLimit: 60000, counting: 'chars',
    connectFields: [{ name: 'token', label: 'Integration token', secret: true }],
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false,
    overrides: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'publishStatus', label: 'Publish as', type: 'select', options: ['public', 'draft', 'unlisted'] },
      { name: 'tags', label: 'Tags (comma separated)', type: 'text' },
    ],
    note: 'Medium no longer issues new integration tokens. Without one, use an assisted profile instead.',
  },
  devto: {
    id: 'devto', name: 'DEV (dev.to)', connect: 'credentials', textLimit: 60000, counting: 'chars',
    connectFields: [{ name: 'apiKey', label: 'API key (Settings, Extensions)', secret: true }],
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: true,
    overrides: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'publishStatus', label: 'Publish as', type: 'select', options: ['public', 'draft'] },
      { name: 'tags', label: 'Tags (comma separated, up to 4)', type: 'text' },
    ],
  },
  discord: {
    id: 'discord', name: 'Discord', connect: 'credentials', textLimit: 2000, counting: 'chars',
    connectFields: [{ name: 'webhookUrl', label: 'Channel webhook URL', secret: true }],
    media: media({ maxImages: 10, maxVideos: 10, mix: true, maxImageBytes: 10 * MB, maxVideoBytes: 10 * MB }), publish: 'api', inbox: false, insights: false, overrides: [],
    note: 'Mentions such as @everyone are sent as plain text.',
  },
  slack: {
    id: 'slack', name: 'Slack', connect: 'credentials', textLimit: 40000, counting: 'chars',
    connectFields: [{ name: 'webhookUrl', label: 'Incoming webhook URL', secret: true }, { name: 'label', label: 'Name this channel', placeholder: '#announcements' }],
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false, overrides: [],
    note: 'Text only. Posts cannot be edited or deleted from here.',
  },
  wordpress: {
    id: 'wordpress', name: 'WordPress', connect: 'credentials', textLimit: 60000, counting: 'chars',
    connectFields: [{ name: 'site', label: 'Site address', placeholder: 'https://yourblog.com' }, { name: 'username', label: 'Username' }, { name: 'appPassword', label: 'Application password', secret: true }],
    media: media({ maxImages: 10, maxVideos: 0 }), publish: 'api', inbox: false, insights: false,
    overrides: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'publishStatus', label: 'Publish as', type: 'select', options: ['publish', 'draft'] },
    ],
  },
  lemmy: {
    id: 'lemmy', name: 'Lemmy', connect: 'credentials', textLimit: 10000, counting: 'chars',
    connectFields: [{ name: 'instance', label: 'Instance URL', placeholder: 'https://lemmy.world' }, { name: 'username', label: 'Username' }, { name: 'password', label: 'Password', secret: true }],
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false,
    overrides: [
      { name: 'community', label: 'Community', type: 'text', required: true },
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'link', label: 'Link', type: 'text' },
    ],
  },
  hashnode: {
    id: 'hashnode', name: 'Hashnode', connect: 'credentials', note: 'Hashnode’s API needs their paid Pro plan.', textLimit: 60000, counting: 'chars',
    connectFields: [{ name: 'token', label: 'Personal access token', secret: true }],
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false,
    overrides: [{ name: 'title', label: 'Title', type: 'text', required: true }, { name: 'tags', label: 'Tags (comma separated, up to 5)', type: 'text' }],
  },
  vk: {
    id: 'vk', name: 'VK', connect: 'credentials', textLimit: 16000, counting: 'chars',
    media: media({ maxImages: 10, maxVideos: 0 }), publish: 'api', inbox: false, connectFields: [{ name: 'accessToken', label: 'Access token', secret: true }, { name: 'communityId', label: 'Community ID (empty for your own wall)' }], insights: true, overrides: [],
  },
  listmonk: {
    id: 'listmonk', name: 'Listmonk (email)', connect: 'credentials', textLimit: 60000, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, connectFields: [{ name: 'site', label: 'Site address', placeholder: 'https://news.example.com' }, { name: 'username', label: 'API user' }, { name: 'token', label: 'API token', secret: true }, { name: 'listId', label: 'List ID' }], insights: true,
    overrides: [{ name: 'title', label: 'Subject', type: 'text', required: true }, { name: 'publishStatus', label: 'Then', type: 'select', options: ['draft', 'send'] }],
    note: 'A campaign stays a draft unless you choose to send it.',
  },
  moltbook: {
    id: 'moltbook', name: 'Moltbook', connect: 'credentials', textLimit: 10000, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, connectFields: [{ name: 'apiKey', label: 'Agent API key', secret: true }], insights: false, overrides: [{ name: 'community', label: 'Submolt', type: 'text', required: true }, { name: 'title', label: 'Title', type: 'text', required: true }],
  },
  whop: {
    id: 'whop', name: 'Whop', connect: 'credentials', textLimit: 40000, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, connectFields: [{ name: 'apiKey', label: 'API key', secret: true }, { name: 'experienceId', label: 'Forum experience ID' }, { name: 'label', label: 'Name this forum' }], insights: false, overrides: [{ name: 'title', label: 'Title', type: 'text' }],
  },
  farcaster: {
    id: 'farcaster', name: 'Farcaster (Warpcast)', connect: 'credentials', textLimit: 320, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, connectFields: [{ name: 'apiKey', label: 'Neynar API key', secret: true }, { name: 'signerUuid', label: 'Signer UUID', secret: true }], insights: false, overrides: [],
    note: 'Uses Neynar, which holds your signer. It has a free plan and paid plans.',
  },
  nostr: {
    id: 'nostr', name: 'Nostr', connect: 'credentials', textLimit: 10000, counting: 'chars',
    media: media({ maxImages: 4 }), publish: 'api', inbox: false, connectFields: [{ name: 'privateKey', label: 'Private key (nsec)', secret: true }, { name: 'relays', label: 'Relays', placeholder: 'wss://relay.damus.io, wss://nos.lol' }], insights: false, overrides: [],
    note: 'Your private key is stored encrypted. Media is added as links.',
  },
  kick: {
    id: 'kick', name: 'Kick', connect: 'oauth', textLimit: 500, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false, overrides: [],
    note: 'Posts a message in your own channel chat.',
  },
  twitch: {
    id: 'twitch', name: 'Twitch', connect: 'oauth', textLimit: 500, counting: 'chars',
    media: media({ maxImages: 0, maxVideos: 0 }), publish: 'api', inbox: false, insights: false, overrides: [],
    note: 'Posts a message in your own channel chat.',
  },
  dribbble: {
    id: 'dribbble', name: 'Dribbble', connect: 'oauth', textLimit: 2000, counting: 'chars',
    media: media({ maxImages: 1, maxVideos: 0, required: 'image' }), publish: 'api', inbox: false, insights: false, overrides: [{ name: 'title', label: 'Title', type: 'text', required: true }, { name: 'tags', label: 'Tags (comma separated)', type: 'text' }],
    note: 'One image per shot, fitted to 800 by 600.',
  },
  skool: {
    id: 'skool', name: 'Skool (assisted)', connect: 'credentials', textLimit: 10000, counting: 'chars',
    connectFields: [{ name: 'label', label: 'Name this profile' }],
    media: media({ maxImages: 10, mix: true }), publish: 'assisted', inbox: false, insights: false, overrides: [],
    note: 'Skool has no official API: you confirm the post yourself.',
  },
  mewe: {
    id: 'mewe', name: 'MeWe (assisted)', connect: 'credentials', textLimit: 10000, counting: 'chars',
    connectFields: [{ name: 'label', label: 'Name this profile' }],
    media: media({ maxImages: 10, mix: true }), publish: 'assisted', inbox: false, insights: false, overrides: [],
    note: 'MeWe only gives API access to approved developers: you confirm the post yourself.',
  },
  assisted: {
    id: 'assisted', name: 'Personal profile (assisted)', connect: 'credentials', textLimit: 10000, counting: 'chars',
    connectFields: [{ name: 'label', label: 'Name this profile', placeholder: 'My personal profile' }],
    media: media({ maxImages: 10, mix: true }), publish: 'assisted', inbox: false, insights: false, overrides: [],
    note: 'No official API: you confirm the post yourself in the target app.',
  },
  sandbox: {
    id: 'sandbox', name: 'Sandbox (test)', connect: 'credentials', textLimit: 500, counting: 'chars',
    connectFields: [{ name: 'label', label: 'Name', placeholder: 'Test account' }],
    media: media({ maxImages: 10, mix: true }), publish: 'api', inbox: true, insights: true, overrides: [],
    note: 'Publishes nowhere. For trying the product without platform keys.',
  },
};

export function countText(text: string, counting: PlatformCapabilities['counting']): number {
  if (counting === 'graphemes') return [...new Intl.Segmenter().segment(text)].length;
  if (counting === 'x') {
    // X: URLs count 23; characters outside the Latin-ish ranges count 2.
    let urls = 0;
    const rest = text.replace(/https?:\/\/\S+/g, () => { urls++; return ''; });
    let n = urls * 23;
    for (const { segment } of new Intl.Segmenter().segment(rest)) {
      const c = segment.codePointAt(0)!;
      const light = c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247);
      n += light ? 1 : 2;
    }
    return n;
  }
  return text.length;
}

export interface MediaInfo { id: string; mimeType: string; sizeBytes: number; alt?: string }
export interface TargetPayload { text: string; media: MediaInfo[]; overrides: Record<string, unknown> }
export interface ValidationResult { ok: boolean; errors: string[]; warnings: string[]; length: number; limit: number }

export function validateForPlatform(platform: PlatformId, p: TargetPayload): ValidationResult {
  const c = PLATFORMS[platform];
  const errors: string[] = [];
  const warnings: string[] = [];
  const length = countText(p.text, c.counting);
  const images = p.media.filter(m => m.mimeType.startsWith('image/'));
  const videos = p.media.filter(m => m.mimeType.startsWith('video/'));
  if (!p.text.trim() && !p.media.length) errors.push('Add text or media.');
  if (length > c.textLimit) errors.push(`Text is ${length}/${c.textLimit} characters.`);
  if (platform === 'telegram' && p.media.length && length > 1024) errors.push('Telegram media captions are limited to 1024 characters.');
  if (images.length > c.media.maxImages) errors.push(c.media.maxImages ? `At most ${c.media.maxImages} images.` : 'Images are not supported.');
  if (videos.length > c.media.maxVideos) errors.push(c.media.maxVideos ? `At most ${c.media.maxVideos} videos.` : 'Video is not supported.');
  if (images.length && videos.length && !c.media.mix) errors.push('Cannot mix images and video.');
  if (c.media.required === 'video' && !videos.length) errors.push('A video is required.');
  if (c.media.required === 'image' && !images.length) errors.push('An image is required.');
  if (c.media.required === 'any' && !p.media.length) errors.push('An image or video is required.');
  if (images.some(m => m.sizeBytes > c.media.maxImageBytes)) errors.push(`Images must be under ${Math.round(c.media.maxImageBytes / 1e6)} MB.`);
  if (videos.some(m => m.sizeBytes > c.media.maxVideoBytes)) errors.push(`Video must be under ${Math.round(c.media.maxVideoBytes / 1e6)} MB.`);
  for (const f of c.overrides) {
    const v = p.overrides[f.name];
    if (f.required && (v === undefined || String(v).trim() === '')) errors.push(`${f.label} is required.`);
    if (v !== undefined && v !== '' && f.options && !f.options.includes(String(v))) errors.push(`${f.label} must be one of ${f.options.join(', ')}.`);
  }
  if (c.publish === 'assisted') warnings.push('You will be reminded to post this yourself.');
  return { ok: errors.length === 0, errors, warnings, length, limit: c.textLimit };
}
