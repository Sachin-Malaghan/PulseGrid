// Platform capability matrix (design §3, §11). One source of truth for the API, web, mobile and MCP.
export const PLATFORM_IDS = [
  'bluesky', 'telegram', 'linkedin', 'x', 'youtube', 'facebook', 'instagram', 'threads',
  'tiktok', 'pinterest', 'reddit', 'mastodon', 'googlebusiness', 'tumblr', 'assisted', 'sandbox',
] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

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
    overrides: [], note: 'Business or Creator accounts only. Media must be reachable on a public URL.',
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

export interface MediaInfo { id: string; mimeType: string; sizeBytes: number }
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
