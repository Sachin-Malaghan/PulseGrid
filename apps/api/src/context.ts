// Shared application services, passed explicitly to every module.
import { EventEmitter } from 'node:events';
import type { Scope, Role, AutonomyLevel, AgentLimits } from '@pulsegrid/shared';
import type { Config } from './config.ts';
import type { Db } from './db/db.ts';
import type { Queue } from './lib/queue.ts';
import type { Vault } from './lib/crypto.ts';
import { id } from './lib/crypto.ts';

export interface AgentGrant {
  id: string; workspaceId: string; userId: string; clientId: string; clientName: string;
  scopes: Scope[]; platformAllowlist: string[]; autonomy: AutonomyLevel; limits: AgentLimits;
  status: string; lastUntrustedReadAt: Date | null;
}
/** Who is making a request. `grant` is present for API keys and AI agents, never for people. */
export interface Actor {
  type: 'user' | 'api_key' | 'agent';
  id: string;
  userId: string;
  workspaceId: string;
  role: Role;
  scopes: Scope[];
  grant?: AgentGrant;
}

export interface Mail { to: string; subject: string; text: string }

export interface Ctx {
  config: Config;
  db: Db;
  queue: Queue;
  vault: Vault;
  fetch: typeof fetch;
  now: () => Date;
  mail: (m: Mail) => Promise<void>;
  /** In-process fan-out for live updates (SSE). */
  live: EventEmitter;
}

/** Transactional outbox: call inside the same transaction as the write it describes. */
export async function emit(ctx: Ctx, workspaceId: string, type: string, payload: Record<string, unknown>) {
  await ctx.db.query('insert into outbox (id, workspace_id, event_type, payload) values ($1,$2,$3,$4)', [id('evt'), workspaceId, type, payload]);
}

export async function audit(ctx: Ctx, actor: { type: string; id: string; workspaceId: string }, action: string, metadata: Record<string, unknown> = {}) {
  await ctx.db.query('insert into audit_log (id, workspace_id, actor_type, actor_id, action, metadata) values ($1,$2,$3,$4,$5,$6)',
    [id('aud'), actor.workspaceId, actor.type, actor.id, action, metadata]);
}
