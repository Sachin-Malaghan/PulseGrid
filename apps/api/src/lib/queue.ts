// Durable job queue on Postgres: delayed jobs, leases, retries with jitter, per-workspace fairness.
import type { Db } from '../db/db.ts';
import { id } from './crypto.ts';

export interface Job { id: string; type: string; workspaceId: string | null; payload: any; attempts: number; maxAttempts: number }
export type Handler = (job: Job) => Promise<void>;

/** Throw to retry after a given delay (e.g. a platform's Retry-After) without using up an attempt. */
export class Reschedule extends Error {
  constructor(public delayMs: number, message = 'rescheduled') { super(message); }
}

export const backoffMs = (attempt: number) => Math.min(3600_000, 30_000 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);

export class Queue {
  private handlers = new Map<string, Handler>();
  constructor(private db: Db, private now: () => Date = () => new Date()) {}

  on(type: string, handler: Handler) { this.handlers.set(type, handler); }

  async add(type: string, payload: unknown, opts: { workspaceId?: string; runAt?: Date; dedupeKey?: string; maxAttempts?: number } = {}) {
    await this.db.query(
      `insert into jobs (id, type, workspace_id, payload, run_at, dedupe_key, max_attempts)
       values ($1,$2,$3,$4,$5,$6,$7) on conflict (dedupe_key) where status in ('pending','running') do nothing`,
      [id('job'), type, opts.workspaceId ?? null, payload, opts.runAt ?? this.now(), opts.dedupeKey ?? null, opts.maxAttempts ?? 5]);
  }

  async cancel(dedupeKey: string) {
    await this.db.query(`delete from jobs where dedupe_key = $1 and status = 'pending'`, [dedupeKey]);
  }

  private async claim(limit: number): Promise<Job[]> {
    const now = this.now();
    return this.db.tx(async () => {
      // Round-robin across workspaces so one large tenant cannot starve the rest.
      const candidates = await this.db.many<{ id: string }>(
        `select id from (select id, run_at, row_number() over (partition by workspace_id order by run_at) as n from jobs
          where (status = 'pending' and run_at <= $1) or (status = 'running' and locked_until < $1)) q
         order by n, run_at limit $2`, [now, limit]);
      if (!candidates.length) return [];
      const rows = await this.db.many(
        `update jobs set status = 'running', attempts = attempts + 1, locked_until = $2
          where id in (select id from jobs where id = any($1::text[])
            and (status = 'pending' or (status = 'running' and locked_until < $3)) for update skip locked)
          returning *`,
        [`{${candidates.map(c => c.id).join(',')}}`, new Date(now.getTime() + 5 * 60_000), now]);
      return rows.map(r => ({ id: r.id, type: r.type, workspaceId: r.workspace_id, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts }));
    });
  }

  private async run(job: Job) {
    try {
      const handler = this.handlers.get(job.type);
      if (!handler) throw new Error(`No handler for job type ${job.type}`);
      await handler(job);
      await this.db.query(`update jobs set status = 'done', locked_until = null where id = $1`, [job.id]);
    } catch (e: any) {
      const reschedule = e instanceof Reschedule;
      const dead = !reschedule && job.attempts >= job.maxAttempts;
      const delay = reschedule ? e.delayMs : backoffMs(job.attempts);
      await this.db.query(
        `update jobs set status = $2, run_at = $3, locked_until = null, last_error = $4, attempts = attempts - $5 where id = $1`,
        [job.id, dead ? 'dead' : 'pending', new Date(this.now().getTime() + delay), String(e.message).slice(0, 500), reschedule ? 1 : 0]);
      if (!reschedule) console.error(JSON.stringify({ level: 'error', msg: 'job failed', type: job.type, job: job.id, dead, error: e.message }));
    }
  }

  /** Run everything currently due. Used by the worker loop and by tests. */
  async drain(concurrency = 8): Promise<number> {
    let total = 0;
    for (;;) {
      const jobs = await this.claim(concurrency);
      if (!jobs.length) return total;
      await Promise.all(jobs.map(j => this.run(j)));
      total += jobs.length;
      if (total > 10_000) return total;
    }
  }
}
