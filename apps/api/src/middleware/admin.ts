import type { NextFunction, Request, Response } from 'express';
import { withRlsContext } from '../db/pool.js';
import { AppError } from '../lib/errors.js';

export async function requirePlatformAdmin(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.authUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const isAdmin = await withRlsContext(req.authUser.id, async (client) => {
      const res = await client.query<{ is_platform_admin: boolean }>(
        'SELECT is_platform_admin FROM public.profiles WHERE id = $1 LIMIT 1',
        [req.authUser!.id],
      );
      return Boolean(res.rows[0]?.is_platform_admin);
    });

    if (!isAdmin) {
      throw new AppError(
        403,
        'PLATFORM_ADMIN_REQUIRED',
        'Platform administrator privileges are required',
      );
    }

    next();
  } catch (err) {
    next(err);
  }
}
