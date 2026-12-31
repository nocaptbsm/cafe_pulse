import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../../');

dotenv.config({ path: path.join(repoRoot, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  AUTH_MODE: z.enum(['local', 'supabase']).default('local'),
  JWT_SECRET: z
    .string()
    .min(16)
    .default('dev-only-cafepulse-local-secret-change-in-production-32chars'),
  ENCRYPTION_KEY: z.string().min(16).default('dev-only-32-char-encryption-key-!'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://localhost:5432/cafepulse_dev'),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_JWT_SECRET: z.string().optional().default(''),
  WHATSAPP_PROVIDER_MODE: z.enum(['mock', 'meta_cloud']).default('mock'),
  META_GRAPH_API_VERSION: z.string().default('v22.0'),
  META_APP_SECRET: z.string().optional().default(''),
  PLATFORM_ADMIN_EMAILS: z.string().optional().default(''),
  CRON_SECRET: z.string().optional().default(''),
});

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  CORS_ORIGIN: string;
  AUTH_MODE: 'local' | 'supabase';
  JWT_SECRET: string;
  ENCRYPTION_KEY: string;
  DATABASE_URL: string;
  SUPABASE_URL: string;
  SUPABASE_JWT_SECRET: string;
  WHATSAPP_PROVIDER_MODE: 'mock' | 'meta_cloud';
  META_GRAPH_API_VERSION: string;
  META_APP_SECRET: string;
  PLATFORM_ADMIN_EMAILS: string;
  CRON_SECRET: string;
  REPO_ROOT: string;
}

export function loadEnv(overrides: Partial<Record<string, string>> = {}): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.parse(merged);

  if (parsed.NODE_ENV === 'production') {
    if (parsed.AUTH_MODE === 'local' && parsed.JWT_SECRET.startsWith('dev-only-')) {
      throw new Error('JWT_SECRET must be set to a secure secret in production');
    }
    if (parsed.ENCRYPTION_KEY.startsWith('dev-only-')) {
      throw new Error('ENCRYPTION_KEY must be set to a secure secret in production');
    }
    if (parsed.AUTH_MODE === 'supabase' && !parsed.SUPABASE_URL && !parsed.SUPABASE_JWT_SECRET) {
      throw new Error('SUPABASE_URL or SUPABASE_JWT_SECRET is required when AUTH_MODE=supabase');
    }
  }

  return {
    ...parsed,
    REPO_ROOT: repoRoot,
  };
}

export const env = loadEnv();
