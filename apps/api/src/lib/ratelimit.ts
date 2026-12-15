// Token buckets in Postgres, shared by every API and worker instance (design §9).
import type { Db } from '../db/db.ts';

export interface LimitResult { ok: boolean; remaining: number; retryAfterMs: number }

export async function takeToken(db: Db, key: string, capacity: number, perMs: number, now = new Date()): Promise<LimitResult> {
  const rate = capacity / perMs;
  return db.tx(async () => {
    await db.query('insert into rate_buckets (key, tokens, updated_at) values ($1,$2,$3) on conflict (key) do nothing', [key, capacity, now]);
    const row = (await db.one('select tokens, updated_at from rate_buckets where key = $1 for update', [key]))!;
    const tokens = Math.min(capacity, row.tokens + Math.max(0, now.getTime() - new Date(row.updated_at).getTime()) * rate);
    const ok = tokens >= 1;
    const left = ok ? tokens - 1 : tokens;
    await db.query('update rate_buckets set tokens = $2, updated_at = $3 where key = $1', [key, left, now]);
    return { ok, remaining: Math.floor(left), retryAfterMs: ok ? 0 : Math.ceil((1 - tokens) / rate) };
  });
}
