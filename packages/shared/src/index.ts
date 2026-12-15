// Shared schemas and types used by the API, SDK, web and mobile (design §7).
import { z } from 'zod';
export * from './platforms.ts';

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
});

export const postInputSchema = z.object({
  text: z.string().max(70000).default(''),
  mediaIds: z.array(z.string()).max(10).default([]),
  targets: z.array(targetInputSchema).min(1).max(50),
  scheduledAt: z.iso.datetime({ offset: true }).nullish(),
  timezone: z.string().max(64).default('UTC'),
  /** Repeat every N days after publishing (recurring / evergreen). */
  repeatEveryDays: z.number().int().min(1).max(365).nullish(),
});
export type PostInput = z.input<typeof postInputSchema>;
export type ParsedPostInput = z.output<typeof postInputSchema>;

export type PostStatus = 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'partial' | 'failed' | 'cancelled';
export type TargetStatus = 'draft' | 'queued' | 'publishing' | 'published' | 'failed' | 'cancelled' | 'action_required';

export interface Account {
  id: string; platform: string; displayName: string; status: 'valid' | 'expiring' | 'needs_reauth' | 'rate_limited'; createdAt: string;
}
export interface MediaAsset {
  id: string; mimeType: string; sizeBytes: number; width: number | null; height: number | null; filename: string; url: string; thumbUrl: string | null; folder: string;
}
export interface Target {
  id: string; accountId: string; platform: string; accountName: string; status: TargetStatus; text: string | null;
  overrides: Record<string, unknown>; externalUrl: string | null; lastError: string | null; attempts: number; publishedAt: string | null;
}
export interface Post {
  id: string; text: string; mediaIds: string[]; status: PostStatus; scheduledAt: string | null; timezone: string;
  repeatEveryDays: number | null; authorType: string; createdAt: string; targets: Target[];
}
