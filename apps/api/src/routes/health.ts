import { Router } from 'express';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';

export const healthRouter = Router();

healthRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const pool = getPool();
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      service: 'cafepulse-api',
      authMode: env.AUTH_MODE,
      whatsappProviderMode: env.WHATSAPP_PROVIDER_MODE,
      timestamp: new Date().toISOString(),
    });
  }),
);
