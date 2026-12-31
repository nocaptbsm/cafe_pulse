import type { NextFunction, Request, Response } from 'express';
import type { RestaurantRole } from '@cafepulse/shared';
import { z } from 'zod';
import { withRlsContext } from '../db/pool.js';
import { AppError } from '../lib/errors.js';

const uuidSchema = z.string().uuid();

export interface TenantContext {
  restaurantId: string;
  role: RestaurantRole;
}

declare global {
  namespace Express {
    interface Request {
      tenant?: TenantContext;
    }
  }
}

export function parseTenantRestaurantId(req: Request): string {
  const candidateId =
    req.params.restaurantId ??
    (typeof req.headers['x-restaurant-id'] === 'string'
      ? req.headers['x-restaurant-id']
      : undefined);

  const parsedId = uuidSchema.safeParse(candidateId);
  if (!parsedId.success) {
    throw new AppError(400, 'INVALID_RESTAURANT_ID', 'A valid restaurantId UUID is required');
  }

  return parsedId.data;
}

export function assertTenantRole(
  role: RestaurantRole | null | undefined,
  allowedRoles?: readonly RestaurantRole[],
): RestaurantRole {
  if (!role) {
    throw new AppError(
      403,
      'FORBIDDEN_WORKSPACE',
      'You do not have access to this cafe workspace',
    );
  }

  if (allowedRoles && !allowedRoles.includes(role)) {
    throw new AppError(
      403,
      'INSUFFICIENT_ROLE',
      `This action requires one of the following roles: ${allowedRoles.join(', ')}`,
    );
  }

  return role;
}

/**
 * Verifies restaurant membership from the database using the authenticated user's RLS context.
 * Never trusts client-supplied restaurant identifiers without explicit membership verification.
 */
export function requireRestaurantMember(allowedRoles?: readonly RestaurantRole[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.authUser) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const restaurantId = parseTenantRestaurantId(req);

      const membership = await withRlsContext(req.authUser.id, async (client) => {
        const res = await client.query<{ role: RestaurantRole }>(
          `
          SELECT role
          FROM public.restaurant_members
          WHERE restaurant_id = $1 AND user_id = $2
          LIMIT 1
          `,
          [restaurantId, req.authUser!.id],
        );
        return res.rows[0] ?? null;
      });

      const role = assertTenantRole(membership?.role, allowedRoles);

      req.tenant = {
        restaurantId,
        role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
