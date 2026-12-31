import { Router } from 'express';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';

export const healthRouter = Router();

healthRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    let database: 'connected' | 'disconnected' = 'disconnected';
    let databaseError: string | undefined;

    try {
      const pool = getPool();
      await pool.query('SELECT 1');
      database = 'connected';
    } catch (err) {
      databaseError = err instanceof Error ? err.message : 'Database connection failed';
    }

    res.status(database === 'connected' ? 200 : 503).json({
      status: database === 'connected' ? 'ok' : 'degraded',
      service: 'cafepulse-api',
      database,
      ...(databaseError && env.NODE_ENV !== 'production' ? { databaseError } : {}),
      authMode: env.AUTH_MODE,
      whatsappProviderMode: env.WHATSAPP_PROVIDER_MODE,
      timestamp: new Date().toISOString(),
    });
  }),
);
