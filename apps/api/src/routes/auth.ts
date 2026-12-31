import { loginSchema, registerSchema } from '@cafepulse/shared';
import { Router } from 'express';
import { env } from '../config/env.js';
import { withRlsContext, withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { signLocalAccessToken } from '../lib/jwt.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { requireAuth } from '../middleware/auth.js';

export const authRouter = Router();

authRouter.get('/config', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
  res.json({
    authMode: env.AUTH_MODE,
    whatsappProviderMode: env.WHATSAPP_PROVIDER_MODE,
  });
});

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    if (env.AUTH_MODE !== 'local') {
      throw new AppError(
        400,
        'SUPABASE_AUTH_MANAGED',
        'Registration is handled through Supabase Auth when AUTH_MODE=supabase',
      );
    }

    const input = registerSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const passwordHash = await hashPassword(input.password);

    const createdUser = await withSystemContext(async (client) => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1',
        [normalizedEmail],
      );
      if (existing.rows.length > 0) {
        throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
      }

      const userInsert = await client.query<{ id: string; email: string }>(
        `
        INSERT INTO auth.users (email, encrypted_password, raw_user_meta_data)
        VALUES ($1, $2, $3::jsonb)
        RETURNING id, email
        `,
        [normalizedEmail, passwordHash, JSON.stringify({ full_name: input.fullName })],
      );
      const authRow = userInsert.rows[0]!;

      const isAdminByEnv = env.PLATFORM_ADMIN_EMAILS.split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
        .includes(normalizedEmail);

      await client.query(
        `
        INSERT INTO public.profiles (id, email, full_name, is_platform_admin)
        VALUES ($1, $2, $3, $4)
        `,
        [authRow.id, authRow.email, input.fullName, isAdminByEnv],
      );

      return {
        id: authRow.id,
        email: authRow.email,
        fullName: input.fullName,
      };
    });

    const token = await signLocalAccessToken(createdUser);

    res.status(201).json({
      accessToken: token,
      user: createdUser,
    });
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    if (env.AUTH_MODE !== 'local') {
      throw new AppError(
        400,
        'SUPABASE_AUTH_MANAGED',
        'Login is handled through Supabase Auth when AUTH_MODE=supabase',
      );
    }

    const input = loginSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();

    const userRow = await withSystemContext(async (client) => {
      const resAuth = await client.query<{
        id: string;
        email: string;
        encrypted_password: string;
        full_name: string | null;
      }>(
        `
        SELECT u.id, u.email, u.encrypted_password, p.full_name
        FROM auth.users u
        LEFT JOIN public.profiles p ON p.id = u.id
        WHERE lower(u.email) = $1
        LIMIT 1
        `,
        [normalizedEmail],
      );
      return resAuth.rows[0] ?? null;
    });

    if (!userRow) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const isValid = await verifyPassword(input.password, userRow.encrypted_password);
    if (!isValid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const user = {
      id: userRow.id,
      email: userRow.email,
      fullName: userRow.full_name ?? undefined,
    };
    const token = await signLocalAccessToken(user);

    res.json({
      accessToken: token,
      user,
    });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUser = req.authUser!;

    const data = await withRlsContext(authUser.id, async (client) => {
      const resMe = await client.query<{
        profile: {
          id: string;
          email: string;
          fullName: string | null;
          isPlatformAdmin: boolean;
        } | null;
        restaurants: Array<{
          id: string;
          role: string;
          name: string;
          slug: string;
          cafeType: string;
          currencyCode: string;
          defaultCountryCode: string;
          timezone: string;
          analyticsScope: string;
        }>;
      }>(
        `
        SELECT
          (
            SELECT json_build_object(
              'id', p.id,
              'email', p.email,
              'fullName', p.full_name,
              'isPlatformAdmin', p.is_platform_admin
            )
            FROM public.profiles p
            WHERE p.id = $1
            LIMIT 1
          ) AS profile,
          coalesce(
            (
              SELECT json_agg(
                json_build_object(
                  'id', rm.restaurant_id,
                  'role', rm.role,
                  'name', r.name,
                  'slug', r.slug,
                  'cafeType', r.cafe_type,
                  'currencyCode', trim(r.currency_code),
                  'defaultCountryCode', r.default_country_code,
                  'timezone', r.timezone,
                  'analyticsScope', r.analytics_scope
                )
                ORDER BY r.created_at ASC
              )
              FROM public.restaurant_members rm
              JOIN public.restaurants r ON r.id = rm.restaurant_id
              WHERE rm.user_id = $1
            ),
            '[]'::json
          ) AS restaurants
        `,
        [authUser.id],
      );

      const row = resMe.rows[0];
      return {
        user: {
          id: authUser.id,
          email: row?.profile?.email ?? authUser.email,
          fullName: row?.profile?.fullName ?? authUser.fullName ?? null,
          isPlatformAdmin: row?.profile?.isPlatformAdmin ?? false,
        },
        restaurants: row?.restaurants ?? [],
      };
    });

    res.json(data);
  }),
);
