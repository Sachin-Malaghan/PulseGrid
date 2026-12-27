// Postgres access. DATABASE_URL uses a real server; without it an embedded Postgres (PGlite) is used.
import { readFile } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}
export interface Db extends Queryable {
  one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  many<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Queries made through this Db inside `fn` join the transaction. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const jsonParam = (v: unknown) =>
  v !== null && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v) ? JSON.stringify(v) : v;

function build(
  root: Queryable,
  begin: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>,
  close: () => Promise<void>,
): Db {
  const scope = new AsyncLocalStorage<Queryable>();
  const db: Db = {
    query: (sql, params = []) => (scope.getStore() ?? root).query(sql, params.map(jsonParam)),
    async one(sql, params) { return (await db.query(sql, params)).rows[0] as any; },
    async many(sql, params) { return (await db.query(sql, params)).rows as any; },
    tx(fn) {
      if (scope.getStore()) return fn();
      return begin(q => scope.run(q, fn));
    },
    close,
  };
  return db;
}

export async function createDb(url: string | undefined, dataDir: string | undefined): Promise<Db> {
  let db: Db;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 20 });
    const wrap = (c: { query(s: string, p?: unknown[]): Promise<any> }): Queryable => ({
      async query(s, p) { const r = await c.query(s, p); return { rows: r.rows, rowCount: r.rowCount ?? 0 }; },
    });
    db = build(wrap(pool), async fn => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn(wrap(client));
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback');
        throw e;
      } finally {
        client.release();
      }
    }, () => pool.end());
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(dataDir);
    await lite.waitReady;
    const wrap = (c: any): Queryable => ({
      async query(s, p) {
        const r = await c.query(s, p);
        return { rows: r.rows, rowCount: r.affectedRows || r.rows.length };
      },
    });
    db = build(wrap(lite), fn => lite.transaction(t => fn(wrap(t))) as Promise<any>, () => lite.close());
  }
  return db;
}

export async function migrate(db: Db, url: string | undefined): Promise<void> {
  await db.query('create table if not exists schema_migrations (version int primary key)');
  for (const [version, file] of [[1, './schema.sql'], [2, './migrations/002_threads.sql'], [3, './migrations/003_feeds.sql'], [4, './migrations/004_automations.sql'], [5, './migrations/005_growth.sql'], [6, './migrations/006_setup.sql'], [7, './migrations/007_promote.sql'], [8, './migrations/008_videos.sql']] as const) {
    if (await db.one('select 1 from schema_migrations where version = $1', [version])) continue;
    const sql = await readFile(new URL(file, import.meta.url), 'utf8');
    const statements = sql.replace(/^\s*--.*$/gm, '').split(/;\s*$/m).map(s => s.trim()).filter(Boolean);
    await db.tx(async () => {
      for (const s of statements) await db.query(s);
      await db.query('insert into schema_migrations (version) values ($1)', [version]);
    });
  }
}
