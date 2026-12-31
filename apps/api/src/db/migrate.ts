import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import { getPgSslConfig } from './pool.js';

export async function runMigrations(databaseUrl: string = env.DATABASE_URL): Promise<string[]> {
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: getPgSslConfig(databaseUrl),
  });
  const appliedNow: string[] = [];

  try {
    const client = await pool.connect();
    try {
      const authCheck = await client.query<{ has_auth_uid: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'auth' AND p.proname = 'uid'
        ) AS has_auth_uid;
      `);

      if (!authCheck.rows[0]?.has_auth_uid) {
        const shimPath = path.join(env.REPO_ROOT, 'supabase/local-dev/0000_auth_shim.sql');
        const shimSql = await fs.readFile(shimPath, 'utf8');
        await client.query('BEGIN');
        await client.query(shimSql);
        await client.query('COMMIT');
      }

      await client.query(`
        CREATE TABLE IF NOT EXISTS public._schema_migrations (
          filename text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        );
        ALTER TABLE public._schema_migrations ENABLE ROW LEVEL SECURITY;
      `);

      const existingRes = await client.query<{ filename: string }>(
        'SELECT filename FROM public._schema_migrations',
      );
      const alreadyApplied = new Set(existingRes.rows.map((r) => r.filename));

      const migrationsDir = path.join(env.REPO_ROOT, 'supabase/migrations');
      const files = (await fs.readdir(migrationsDir))
        .filter((file) => file.endsWith('.sql'))
        .sort();

      for (const file of files) {
        if (alreadyApplied.has(file)) {
          continue;
        }
        const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(
            'INSERT INTO public._schema_migrations (filename) VALUES ($1)',
            [file],
          );
          await client.query('COMMIT');
          appliedNow.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  return appliedNow;
}

const isExecutedDirectly =
  process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));

if (isExecutedDirectly) {
  runMigrations()
    .then((applied) => {
      if (applied.length === 0) {
        console.log('[migrate] Database schema is up to date.');
      } else {
        console.log(`[migrate] Applied ${applied.length} migration(s):`, applied.join(', '));
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error('[migrate] Migration failed:', err);
      process.exit(1);
    });
}
