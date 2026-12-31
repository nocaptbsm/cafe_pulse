import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { withRlsContext } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken, type VerifiedJwtUser } from '../lib/jwt.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: VerifiedJwtUser;
    }
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Empty bearer token');
    }

    const verified = await verifyAccessToken(token);
    const adminEmails = env.PLATFORM_ADMIN_EMAILS.split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const isAdminByEnv = verified.email ? adminEmails.includes(verified.email.toLowerCase()) : false;

    // Ensure profile exists for Supabase-provisioned users under RLS.
    await withRlsContext(verified.id, async (client) => {
      await client.query(
        `
        INSERT INTO public.profiles (id, email, full_name, is_platform_admin)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE
          SET email = COALESCE(NULLIF(EXCLUDED.email, ''), public.profiles.email),
              full_name = COALESCE(public.profiles.full_name, EXCLUDED.full_name),
              is_platform_admin = public.profiles.is_platform_admin OR EXCLUDED.is_platform_admin
        `,
        [
          verified.id,
          verified.email || `${verified.id}@unknown.local`,
          verified.fullName ?? null,
          isAdminByEnv,
        ],
      );
    });

    req.authUser = verified;
    next();
  } catch (err) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token'));
  }
}
