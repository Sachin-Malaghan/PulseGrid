// Platform adapter contract (design §11).
import type { PlatformId } from '@pulsegrid/shared';

export interface TokenSet { accessToken: string; refreshToken?: string; expiresAt?: Date; scopes?: string; meta?: Record<string, unknown> }
export interface ConnectedAccount extends TokenSet { externalId: string; displayName: string }
export interface AccountRef {
  id: string; externalId: string; displayName: string; accessToken: string; refreshToken?: string; meta: Record<string, any>;
}
export interface MediaFile {
  mimeType: string; sizeBytes: number; filename: string;
  /** Description for people who cannot see the image. */
  alt?: string;
  /** Signed, expiring public URL for platforms that fetch media themselves. */
  publicUrl: string;
  read(): Promise<Buffer>;
}
export interface PublishInput { text: string; media: MediaFile[]; overrides: Record<string, any>; idempotencyKey: string; thumbnail?: MediaFile;
  /** Set for the second and later parts of a thread. */
  replyTo?: { rootId: string; parentId: string };
  poll?: { options: string[]; durationMinutes: number };
  contentType?: string;
  /** The platform holds the post and publishes it at this time. */
  publishAt?: Date;
}
export interface PublishResult { externalId: string; url?: string }
export interface InboxItem {
  threadId: string; type: 'comment' | 'message' | 'review' | 'mention'; messageId: string; author: string; body: string; at: Date;
}
export interface InboxBatch { items: InboxItem[]; meta?: Record<string, unknown> }
export interface Metrics {
  impressions?: number; reach?: number; likes?: number; comments?: number; shares?: number; clicks?: number; views?: number;
  platformSpecific?: Record<string, unknown>;
}

export interface AdapterEnv {
  fetch: typeof fetch;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

export interface PreflightCheck { id: string; label: string; ok: boolean; fix?: string }

export interface PlatformAdapter {
  platform: PlatformId;
  /** False when the operator has not supplied this platform's app keys. */
  configured(): boolean;

  connect?(fields: Record<string, string>): Promise<ConnectedAccount[]>;
  authUrl?(p: { state: string; redirectUri: string; codeChallenge: string }): string;
  exchangeCode?(p: { code: string; redirectUri: string; codeVerifier: string }): Promise<ConnectedAccount[]>;
  refreshToken?(account: AccountRef): Promise<TokenSet>;

  publish(account: AccountRef, input: PublishInput): Promise<PublishResult>;
  /** Delete a published post (or one the platform is holding). Absent when the API cannot. */
  remove?(account: AccountRef, postId: string): Promise<void>;
  edit?(account: AccountRef, postId: string, text: string, hasMedia?: boolean): Promise<void>;
  /** A comment on one's own post, for platforms without threads. */
  comment?(account: AccountRef, postId: string, text: string): Promise<{ externalId: string }>;
  /** Shares one's own post again. */
  repost?(account: AccountRef, postId: string): Promise<void>;
  /** Live checks that posting will work, beyond the stored token state. */
  preflight?(account: AccountRef): Promise<PreflightCheck[]>;
  /** Units of the daily quota that one publish uses (default 1). */
  quotaCost?(input: PublishInput): number;
  /** Used after an ambiguous failure to avoid posting twice. */
  findRecent?(account: AccountRef, input: PublishInput, since: Date): Promise<PublishResult | undefined>;

  fetchInbox?(account: AccountRef, since: Date, postIds: string[]): Promise<InboxBatch>;
  reply?(account: AccountRef, thread: { threadId: string; lastMessageId: string }, body: string): Promise<{ externalId: string }>;
  /** Answers a comment with a private message. Absent unless the network allows it on this server. */
  privateReply?(account: AccountRef, commentId: string, body: string): Promise<{ externalId: string }>;
  hide?(account: AccountRef, messageId: string): Promise<void>;

  fetchInsights?(account: AccountRef, postIds: string[]): Promise<Record<string, Metrics>>;
  fetchFollowers?(account: AccountRef): Promise<number | undefined>;
}
