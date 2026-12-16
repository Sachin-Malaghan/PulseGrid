// Content types, thread rules, auto-split and publishing quotas (update checklist sections 2-3).
import { countText, PLATFORMS, validateForPlatform, type MediaInfo, type PlatformId, type ValidationResult } from './platforms.ts';

export type ContentType = 'feed' | 'thread' | 'story' | 'reel' | 'short';
/** Content types a person picks; feed and thread follow from the number of parts. */
export const SPECIAL_TYPES: Partial<Record<PlatformId, ContentType[]>> = { instagram: ['story', 'reel'], facebook: ['story'], youtube: ['short'], sandbox: ['story'] };
export interface PollRules { maxOptions: number; optionLength: number }
export const POLLS: Partial<Record<PlatformId, PollRules>> = {
  x: { maxOptions: 4, optionLength: 25 }, mastodon: { maxOptions: 4, optionLength: 50 }, telegram: { maxOptions: 10, optionLength: 100 },
  threads: { maxOptions: 4, optionLength: 25 }, linkedin: { maxOptions: 4, optionLength: 30 }, sandbox: { maxOptions: 4, optionLength: 25 },
};
/** Platforms that can hold a post and publish it themselves at the set time. */
export const NATIVE_SCHEDULE: PlatformId[] = ['youtube', 'facebook', 'sandbox'];
/** Platforms with no threads where the first comment is a real comment on the post. */
const COMMENTS: PlatformId[] = ['vk', 'whop', 'linkedin', 'facebook', 'instagram', 'youtube'];
const EDITABLE: PlatformId[] = ['mastodon', 'linkedin', 'facebook', 'youtube', 'telegram', 'reddit', 'devto', 'discord', 'wordpress', 'lemmy', 'dribbble', 'sandbox'];
const DELETABLE: PlatformId[] = ['x', 'bluesky', 'mastodon', 'linkedin', 'facebook', 'threads', 'youtube', 'telegram', 'reddit', 'pinterest', 'tumblr', 'discord', 'wordpress', 'lemmy', 'vk', 'farcaster', 'nostr', 'dribbble', 'sandbox'];

/** Platforms where a post can be replied to by its author through the API. */
const THREADS: Partial<Record<PlatformId, number>> = { x: 25, threads: 25, bluesky: 50, mastodon: 50, farcaster: 25, nostr: 50, sandbox: 25 };
const ALT_TEXT: PlatformId[] = ['x', 'bluesky', 'mastodon', 'linkedin', 'sandbox'];
const ACCOUNT_TYPE: Partial<Record<PlatformId, string>> = {
  instagram: 'Business or Creator account', facebook: 'Page you administer', threads: 'Public profile',
  youtube: 'Channel', googlebusiness: 'Verified business profile', telegram: 'Bot that is an admin of the channel',
};

export interface Quota { limit: number; scope: 'project' | 'account' }
/** Posts per day. Defaults from platform documentation; verify them, and override with QUOTA_<PLATFORM>_PER_DAY. */
export const DEFAULT_QUOTAS: Partial<Record<PlatformId, Quota>> = {
  youtube: { limit: 100, scope: 'project' }, instagram: { limit: 100, scope: 'account' }, threads: { limit: 250, scope: 'account' },
};

export function capabilitiesFor(platform: PlatformId) {
  const c = PLATFORMS[platform];
  const maxSegments = THREADS[platform] ?? 1;
  return {
    platform, name: c.name, textLimit: c.textLimit, media: c.media, publish: c.publish,
    contentTypes: ['feed', ...(maxSegments > 1 ? ['thread'] : []), ...(SPECIAL_TYPES[platform] ?? [])] as ContentType[],
    thread: { supported: maxSegments > 1, maxSegments },
    altText: ALT_TEXT.includes(platform), firstComment: maxSegments > 1 || COMMENTS.includes(platform),
    poll: POLLS[platform] ?? null, nativeSchedule: NATIVE_SCHEDULE.includes(platform),
    postPublishActions: [...(EDITABLE.includes(platform) ? ['edit'] : []), ...(DELETABLE.includes(platform) ? ['delete'] : [])],
    quota: DEFAULT_QUOTAS[platform] ?? null, requiredAccountType: ACCOUNT_TYPE[platform] ?? null,
    platformFields: c.overrides,
  };
}

/** Split long text at paragraph, then sentence, then word boundaries so each part fits the platform. */
export function splitIntoThread(text: string, platform: PlatformId): string[] {
  const { textLimit, counting } = PLATFORMS[platform];
  const fits = (s: string) => countText(s, counting) <= textLimit;
  const parts: string[] = [];
  let current = '';
  const add = (piece: string, glue: string) => {
    const joined = current ? current + glue + piece : piece;
    if (fits(joined)) { current = joined; return; }
    if (current) parts.push(current);
    current = piece;
  };
  for (const paragraph of text.trim().split(/\n{2,}/)) {
    if (fits(paragraph)) { add(paragraph, '\n\n'); continue; }
    let glue = '\n\n';
    for (const sentence of paragraph.match(/[^.!?\n]+[.!?]*\s*/g) ?? [paragraph]) {
      for (const word of fits(sentence.trim()) ? [sentence.trim()] : sentence.trim().split(/\s+/)) {
        if (!word) continue;
        if (fits(word)) add(word, glue);
        else {
          // A single word longer than the limit (rare): cut it by characters.
          let chunk = '';
          for (const ch of word) {
            if (!fits(chunk + ch)) { add(chunk, glue); chunk = ''; }
            chunk += ch;
          }
          add(chunk, glue);
        }
        glue = ' ';
      }
    }
  }
  if (current) parts.push(current);
  return parts;
}

export interface Segment<M = MediaInfo> { text: string; media: M[] }
export interface PlannedSegment<M = MediaInfo> extends Segment<M> { segmentPosition: number | null }

/** What one account actually receives: its own text replaces the whole thread; a first comment becomes a reply. */
export function targetSegments<M>(platform: PlatformId, segments: Segment<M>[], t: { text?: string | null; firstComment?: string | null }): PlannedSegment<M>[] {
  const own: PlannedSegment<M>[] = t.text != null
    ? [{ text: t.text, media: segments[0]?.media ?? [], segmentPosition: null }]
    : segments.map((s, i) => ({ ...s, segmentPosition: i }));
  if (t.firstComment?.trim() && capabilitiesFor(platform).firstComment) own.push({ text: t.firstComment, media: [], segmentPosition: null });
  return own;
}

export interface ThreadCheck extends ValidationResult {
  contentType: ContentType;
  segments: { length: number; errors: string[] }[];
  /** Offered when the text is too long for a platform that supports threads. Never applied silently. */
  suggestedSegments?: string[];
}

export interface Poll { options: string[]; durationMinutes: number }
export interface PlanOptions { text?: string | null; overrides: Record<string, unknown>; firstComment?: string | null; contentType?: string | null; scheduleMode?: string | null }

export function validateThread(platform: PlatformId, p: { segments: Segment[] } & PlanOptions): ThreadCheck {
  const caps = capabilitiesFor(platform);
  const planned = targetSegments(platform, p.segments, p);
  const errors: string[] = [];
  const warnings = new Set<string>();
  const own = p.text != null ? 1 : p.segments.length;
  if (own > caps.thread.maxSegments) errors.push(caps.thread.supported ? `At most ${caps.thread.maxSegments} posts in a thread.` : 'Threads are not supported: give this account its own text.');
  if (p.firstComment?.trim() && !caps.firstComment) warnings.add('First comment is not supported here and will be skipped.');
  if (p.firstComment && platform === 'linkedin' && p.firstComment.length > 1250) errors.push('LinkedIn comments are limited to 1250 characters.');

  const type = p.contentType;
  const media = planned[0]?.media ?? [];
  if (type === 'story' || type === 'reel' || type === 'short') {
    if (!caps.contentTypes.includes(type)) errors.push(`${caps.name} has no ${type} posts.`);
    if (media.length !== 1) errors.push(`A ${type} takes exactly one file.`);
    else if (type !== 'story' && !media[0]!.mimeType.startsWith('video/')) errors.push(`A ${type} must be a video.`);
    else if (platform === 'facebook' && !media[0]!.mimeType.startsWith('image/')) errors.push('Only image stories can be sent to Facebook.');
    if (own > 1) errors.push(`A ${type} cannot be a thread.`);
    if (type === 'story' && planned[0]?.text.trim()) warnings.add('Stories do not show the caption.');
    if (type === 'short') warnings.add('YouTube treats it as a Short only if it is vertical or square and at most 3 minutes.');
  }
  const poll = p.overrides.poll as Poll | undefined;
  if (poll) {
    const rules = caps.poll;
    if (!rules) errors.push(`${caps.name} does not take polls.`);
    else {
      const options = poll.options.map(o => o.trim());
      if (options.length < 2 || options.length > rules.maxOptions) errors.push(`A poll needs 2 to ${rules.maxOptions} choices.`);
      if (options.some(o => !o || o.length > rules.optionLength)) errors.push(`Each choice needs 1 to ${rules.optionLength} characters.`);
      if (new Set(options).size !== options.length) errors.push('Poll choices must differ.');
      if (media.length) errors.push('A poll cannot have images or video.');
      if (platform === 'linkedin' && ![1440, 4320, 10080, 20160].includes(poll.durationMinutes)) errors.push('LinkedIn polls run for 1, 3, 7 or 14 days.');
      if (platform === 'telegram' && (planned[0]?.text.length ?? 0) > 300) errors.push('A Telegram poll question is limited to 300 characters.');
      if (!planned[0]?.text.trim()) errors.push('A poll needs a question.');
    }
  }
  if (p.scheduleMode === 'platform') {
    if (!caps.nativeSchedule) errors.push(`${caps.name} cannot schedule posts itself.`);
    if (planned.length > 1) errors.push('A post held by the platform cannot be a thread or have a first comment.');
    if (type === 'story') errors.push('Stories cannot be scheduled on the platform.');
  }
  const segments = planned.map((s, i) => {
    const r = validateForPlatform(platform, { text: s.text, media: s.media, overrides: p.overrides });
    // Media and required-field rules describe the post as a whole, so later parts only need text that fits.
    let found = i === 0 ? r.errors : r.errors.filter(e => e.startsWith('Text is') || e.startsWith('Add text'));
    // A story needs no caption.
    if (type === 'story') found = found.filter(e => !e.startsWith('Text is'));
    errors.push(...found.map(e => (planned.length > 1 ? `Part ${i + 1}: ${e}` : e)));
    r.warnings.forEach(w => warnings.add(w));
    if (caps.altText && s.media.some(m => m.mimeType.startsWith('image/') && !m.alt?.trim())) warnings.add('An image has no alt text.');
    return { length: r.length, errors: found };
  });
  const first = planned[0]!;
  const tooLong = caps.thread.supported && own === 1 && countText(first.text, PLATFORMS[platform].counting) > caps.textLimit;
  return {
    ok: errors.length === 0, errors, warnings: [...warnings], length: segments[0]!.length, limit: caps.textLimit,
    contentType: type === 'story' || type === 'reel' || type === 'short' ? type : own > 1 ? 'thread' : 'feed', segments, ...(tooLong ? { suggestedSegments: splitIntoThread(first.text, platform) } : {}),
  };
}
