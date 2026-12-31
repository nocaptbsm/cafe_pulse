import { Pool, type PoolClient } from 'pg';
import { env } from '../config/env.js';

let sharedPool: Pool | null = null;

export function getPgSslConfig(databaseUrl: string): { rejectUnauthorized: boolean } | undefined {
  const isLocal =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('::1');
  if (isLocal && !databaseUrl.includes('sslmode=require')) {
    return undefined;
  }
  return { rejectUnauthorized: false };
}

export function getPool(databaseUrl = env.DATABASE_URL): Pool {
  if (!sharedPool || databaseUrl !== env.DATABASE_URL) {
    const pool = new Pool({
      connectionString: databaseUrl,
      ssl: getPgSslConfig(databaseUrl),
    });
    if (databaseUrl === env.DATABASE_URL) {
      sharedPool = pool;
    }
    return pool;
  }
  return sharedPool;
}

export async function closeSharedPool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

/**
 * Runs database operations inside a transaction bound to Supabase-compatible
 * PostgreSQL RLS context (`authenticated` role + `request.jwt.claim.sub`).
 */
export async function withRlsContext<T>(
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
  pool: Pool = getPool(),
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE authenticated');
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)",
      [userId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs privileged system-level operations (migrations, local auth lookup, webhooks, background workers).
 * Never use for tenant-scoped user endpoints unless RLS context cannot apply (e.g. exact-email member lookup).
 */
export async function withSystemContext<T>(
  fn: (client: PoolClient) => Promise<T>,
  pool: Pool = getPool(),
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
