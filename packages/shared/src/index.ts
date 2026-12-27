// Shared schemas and types used by the API, SDK, web and mobile (design §7).
import { z } from 'zod';
export * from './platforms.ts';
export * from './setup.ts';
export * from './video.ts';
export * from './promote.ts';
import type { ContentType } from './threads.ts';
export * from './threads.ts';

export const ROLES = ['owner', 'admin', 'editor', 'approver', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const SCOPES = ['read', 'draft', 'publish', 'media', 'analytics', 'inbox.read', 'inbox.draft', 'inbox.reply', 'manage'] as const;
export type Scope = (typeof SCOPES)[number];
/** Scopes an AI agent or API key may hold. `manage` is humans only. */
export const DELEGABLE_SCOPES = SCOPES.filter(s => s !== 'manage');

export const AUTONOMY_LEVELS = ['read_only', 'draft_only', 'approval_required', 'limited_autopublish', 'full_autopublish'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const agentLimitsSchema = z.object({
  dailyPostCap: z.number().int().min(0).max(1000).default(10),
  monthlyPostCap: z.number().int().min(0).max(20000).default(200),
  /** UTC hours during which autopublish is allowed, e.g. [9, 18]. */
  allowedHoursUtc: z.tuple([z.number().int().min(0).max(23), z.number().int().min(1).max(24)]).optional(),
  bannedTerms: z.array(z.string().min(1)).max(100).default([]),
  allowLinks: z.boolean().default(true),
});
export type AgentLimits = z.infer<typeof agentLimitsSchema>;

export const targetInputSchema = z.object({
  accountId: z.string().min(1),
  text: z.string().max(70000).optional(),
  overrides: z.record(z.string(), z.unknown()).default({}),
  /** Same as overrides; the name used by the API for platform-specific fields. */
  platformFields: z.record(z.string(), z.unknown()).optional(),
  contentType: z.enum(['feed', 'thread', 'story', 'reel', 'short']).optional(),
  poll: z.object({ options: z.array(z.string().max(100)).min(2).max(10), durationMinutes: z.number().int().min(5).max(20160).default(1440) }).optional(),
  firstComment: z.string().max(10000).optional(),
  /** 'platform' hands the post to the platform early, to publish at the set time. */
  scheduleMode: z.enum(['internal', 'platform']).optional(),
});

export const segmentInputSchema = z.object({
  text: z.string().max(70000).default(''),
  mediaIds: z.array(z.string()).max(10).default([]),
});

export const postInputSchema = z.object({
  text: z.string().max(70000).default(''),
  mediaIds: z.array(z.string()).max(10).default([]),
  /** A thread. When given, it replaces text and mediaIds (which mirror the first segment). */
  segments: z.array(segmentInputSchema).min(1).max(50).optional(),
  /** Description of each media item, by media id. */
  altText: z.record(z.string(), z.string().max(1500)).default({}),
  targets: z.array(targetInputSchema).min(1).max(50),
  scheduledAt: z.iso.datetime({ offset: true }).nullish(),
  timezone: z.string().max(64).default('UTC'),
  /** Repeat every N days after publishing (recurring / evergreen). */
  repeatEveryDays: z.number().int().min(1).max(365).nullish(),
});
export type PostInput = z.input<typeof postInputSchema>;
export type ParsedPostInput = z.output<typeof postInputSchema>;

export type PostStatus = 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'partial' | 'failed' | 'cancelled';
export type TargetStatus = 'draft' | 'queued' | 'publishing' | 'published' | 'partial' | 'failed' | 'cancelled' | 'action_required' | 'scheduled_on_platform' | 'edited' | 'deleted';

export interface Preflight { ok: boolean; checkedAt: string; checks: { id: string; label: string; ok: boolean; fix?: string }[] }
export interface QuotaStatus { accountId: string; accountName: string; platform: string; scope: 'project' | 'account'; used: number; limit: number; resetsAt: string }

export interface Account {
  id: string; platform: string; displayName: string; status: 'valid' | 'expiring' | 'needs_reauth' | 'rate_limited' | 'sample'; createdAt: string;
  preflight: Preflight | null;
}
export interface MediaAsset {
  id: string; mimeType: string; sizeBytes: number; width: number | null; height: number | null; filename: string; url: string; thumbUrl: string | null; folder: string;
}
export interface Target {
  id: string; accountId: string; platform: string; accountName: string; status: TargetStatus; text: string | null;
  overrides: Record<string, unknown>; externalUrl: string | null; lastError: string | null; attempts: number; publishedAt: string | null; contentType: ContentType; firstComment: string | null; scheduleMode: 'internal' | 'platform'; segments: TargetSegment[];
}
export interface TargetSegment { position: number; text: string; status: 'pending' | 'published' | 'failed' | 'deleted'; externalUrl: string | null; error: string | null }
export interface Post {
  segments: { text: string; mediaIds: string[] }[]; altText: Record<string, string>;
  id: string; text: string; mediaIds: string[]; status: PostStatus; scheduledAt: string | null; timezone: string;
  repeatEveryDays: number | null; authorType: string; createdAt: string; targets: Target[];
}
