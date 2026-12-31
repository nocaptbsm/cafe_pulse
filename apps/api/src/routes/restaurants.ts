import { randomBytes } from 'node:crypto';
import {
  addMemberSchema,
  createRestaurantSchema,
  DEFAULT_RFM_CONFIG_BY_CAFE_TYPE,
  SYSTEM_SEGMENT_PRESETS,
  updateRestaurantSchema,
} from '@cafepulse/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsContext, withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRestaurantMember } from '../middleware/tenant.js';
import { recomputeRestaurantIntelligence } from '../services/intelligenceEngine.js';

export const restaurantsRouter = Router();

function buildUniqueSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'cafe';
  return `${base}-${randomBytes(2).toString('hex')}`;
}

restaurantsRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.authUser!.id;
    const rows = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        slug: string;
        cafe_type: string;
        default_country_code: string;
        currency_code: string;
        timezone: string;
        subscription_tier: string;
        analytics_scope: string;
        messaging_cooldown_hours: number;
        role: string;
        created_at: string;
      }>(
        `
        SELECT
          r.id,
          r.name,
          r.slug,
          r.cafe_type,
          r.default_country_code,
          r.currency_code,
          r.timezone,
          r.subscription_tier,
          r.analytics_scope,
          r.messaging_cooldown_hours,
          rm.role,
          r.created_at
        FROM public.restaurants r
        JOIN public.restaurant_members rm ON rm.restaurant_id = r.id
        WHERE rm.user_id = $1
        ORDER BY r.created_at ASC
        `,
        [userId],
      );
      return result.rows;
    });

    res.json({
      restaurants: rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        cafeType: row.cafe_type,
        defaultCountryCode: row.default_country_code,
        currencyCode: row.currency_code.trim(),
        timezone: row.timezone,
        subscriptionTier: row.subscription_tier,
        analyticsScope: row.analytics_scope,
        messagingCooldownHours: row.messaging_cooldown_hours,
        role: row.role,
        createdAt: row.created_at,
      })),
    });
  }),
);

restaurantsRouter.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.authUser!.id;
    const input = createRestaurantSchema.parse(req.body);
    const rfmConfig = DEFAULT_RFM_CONFIG_BY_CAFE_TYPE[input.cafeType];
    const slug = buildUniqueSlug(input.name);

    const created = await withRlsContext(userId, async (client) => {
      const restRes = await client.query<{
        id: string;
        name: string;
        slug: string;
        cafe_type: string;
        default_country_code: string;
        currency_code: string;
        timezone: string;
        subscription_tier: string;
        rfm_config: unknown;
        messaging_cooldown_hours: number;
        analytics_scope: string;
        created_at: string;
      }>(
        `
        INSERT INTO public.restaurants (
          name,
          slug,
          cafe_type,
          default_country_code,
          currency_code,
          timezone,
          rfm_config,
          messaging_cooldown_hours,
          created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
        RETURNING
          id,
          name,
          slug,
          cafe_type,
          default_country_code,
          currency_code,
          timezone,
          subscription_tier,
          rfm_config,
          messaging_cooldown_hours,
          analytics_scope,
          created_at
        `,
        [
          input.name,
          slug,
          input.cafeType,
          input.defaultCountryCode,
          input.currencyCode,
          input.timezone,
          JSON.stringify(rfmConfig),
          input.messagingCooldownHours,
          userId,
        ],
      );

      const restaurant = restRes.rows[0]!;

      await client.query(
        `
        INSERT INTO public.restaurant_members (restaurant_id, user_id, role, invited_by)
        VALUES ($1, $2, 'owner', $2)
        `,
        [restaurant.id, userId],
      );

      for (const preset of SYSTEM_SEGMENT_PRESETS) {
        await client.query(
          `
          INSERT INTO public.customer_segments (
            restaurant_id,
            key,
            name,
            description,
            is_system,
            rules,
            suggested_strategy
          )
          VALUES ($1, $2, $3, $4, true, $5::jsonb, $6)
          `,
          [
            restaurant.id,
            preset.key,
            preset.name,
            preset.description,
            JSON.stringify({ type: 'rfm_preset', key: preset.key }),
            preset.suggestedStrategy,
          ],
        );
      }

      await client.query(
        `
        INSERT INTO public.whatsapp_accounts (restaurant_id, provider_mode, connection_status)
        VALUES ($1, 'mock', 'not_configured')
        `,
        [restaurant.id],
      );

      return restaurant;
    });

    res.status(201).json({
      restaurant: {
        id: created.id,
        name: created.name,
        slug: created.slug,
        cafeType: created.cafe_type,
        defaultCountryCode: created.default_country_code,
        currencyCode: created.currency_code.trim(),
        timezone: created.timezone,
        subscriptionTier: created.subscription_tier,
        rfmConfig: created.rfm_config,
        messagingCooldownHours: created.messaging_cooldown_hours,
        analyticsScope: created.analytics_scope,
        role: 'owner',
        createdAt: created.created_at,
      },
    });
  }),
);

restaurantsRouter.get(
  '/:restaurantId',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId, role } = req.tenant!;
    const userId = req.authUser!.id;

    const restaurant = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        slug: string;
        cafe_type: string;
        default_country_code: string;
        currency_code: string;
        timezone: string;
        subscription_tier: string;
        rfm_config: unknown;
        messaging_cooldown_hours: number;
        analytics_scope: string;
        created_at: string;
      }>(
        `
        SELECT
          id,
          name,
          slug,
          cafe_type,
          default_country_code,
          currency_code,
          timezone,
          subscription_tier,
          rfm_config,
          messaging_cooldown_hours,
          analytics_scope,
          created_at
        FROM public.restaurants
        WHERE id = $1
        LIMIT 1
        `,
        [restaurantId],
      );
      return result.rows[0];
    });

    if (!restaurant) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Cafe workspace not found');
    }

    res.json({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        cafeType: restaurant.cafe_type,
        defaultCountryCode: restaurant.default_country_code,
        currencyCode: restaurant.currency_code.trim(),
        timezone: restaurant.timezone,
        subscriptionTier: restaurant.subscription_tier,
        rfmConfig: restaurant.rfm_config,
        messagingCooldownHours: restaurant.messaging_cooldown_hours,
        analyticsScope: restaurant.analytics_scope,
        role,
        createdAt: restaurant.created_at,
      },
    });
  }),
);

restaurantsRouter.patch(
  '/:restaurantId',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId, role } = req.tenant!;
    const userId = req.authUser!.id;
    const input = updateRestaurantSchema.parse(req.body);

    const updated = await withRlsContext(userId, async (client) => {
      const currentRes = await client.query<{
        name: string;
        cafe_type: string;
        default_country_code: string;
        currency_code: string;
        timezone: string;
        messaging_cooldown_hours: number;
        rfm_config: unknown;
      }>(
        `
        SELECT name, cafe_type, default_country_code, currency_code, timezone, messaging_cooldown_hours, rfm_config
        FROM public.restaurants
        WHERE id = $1
        LIMIT 1
        `,
        [restaurantId],
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Cafe workspace not found');
      }

      const nextName = input.name ?? current.name;
      const nextCafeType = input.cafeType ?? current.cafe_type;
      const nextCountry = input.defaultCountryCode ?? current.default_country_code;
      const nextCurrency = input.currencyCode ?? current.currency_code.trim();
      const nextTimezone = input.timezone ?? current.timezone;
      const nextCooldown = input.messagingCooldownHours ?? current.messaging_cooldown_hours;
      const nextRfmConfig = input.rfmConfig ?? current.rfm_config;

      const updateRes = await client.query<{
        id: string;
        name: string;
        slug: string;
        cafe_type: string;
        default_country_code: string;
        currency_code: string;
        timezone: string;
        subscription_tier: string;
        rfm_config: unknown;
        messaging_cooldown_hours: number;
        analytics_scope: string;
      }>(
        `
        UPDATE public.restaurants
        SET
          name = $2,
          cafe_type = $3,
          default_country_code = $4,
          currency_code = $5,
          timezone = $6,
          messaging_cooldown_hours = $7,
          rfm_config = $8::jsonb
        WHERE id = $1
        RETURNING
          id,
          name,
          slug,
          cafe_type,
          default_country_code,
          currency_code,
          timezone,
          subscription_tier,
          rfm_config,
          messaging_cooldown_hours,
          analytics_scope
        `,
        [
          restaurantId,
          nextName,
          nextCafeType,
          nextCountry,
          nextCurrency,
          nextTimezone,
          nextCooldown,
          JSON.stringify(nextRfmConfig),
        ],
      );
      const updatedRow = updateRes.rows[0]!;
      if (input.rfmConfig) {
        await recomputeRestaurantIntelligence(client, restaurantId);
      }
      return updatedRow;
    });

    res.json({
      restaurant: {
        id: updated.id,
        name: updated.name,
        slug: updated.slug,
        cafeType: updated.cafe_type,
        defaultCountryCode: updated.default_country_code,
        currencyCode: updated.currency_code.trim(),
        timezone: updated.timezone,
        subscriptionTier: updated.subscription_tier,
        rfmConfig: updated.rfm_config,
        messagingCooldownHours: updated.messaging_cooldown_hours,
        analyticsScope: updated.analytics_scope,
        role,
      },
    });
  }),
);

restaurantsRouter.get(
  '/:restaurantId/members',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    const members = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        user_id: string;
        role: string;
        email: string;
        full_name: string | null;
        created_at: string;
      }>(
        `
        SELECT
          rm.id,
          rm.user_id,
          rm.role,
          p.email,
          p.full_name,
          rm.created_at
        FROM public.restaurant_members rm
        JOIN public.profiles p ON p.id = rm.user_id
        WHERE rm.restaurant_id = $1
        ORDER BY rm.created_at ASC
        `,
        [restaurantId],
      );
      return result.rows;
    });

    res.json({
      members: members.map((m) => ({
        id: m.id,
        userId: m.user_id,
        role: m.role,
        email: m.email,
        fullName: m.full_name,
        createdAt: m.created_at,
      })),
    });
  }),
);

restaurantsRouter.post(
  '/:restaurantId/members',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId, role: callerRole } = req.tenant!;
    const userId = req.authUser!.id;
    const input = addMemberSchema.parse(req.body);

    if (input.role === 'owner' && callerRole !== 'owner') {
      throw new AppError(403, 'INSUFFICIENT_ROLE', 'Only an owner can grant the owner role');
    }

    const targetProfile = await withSystemContext(async (client) => {
      const profileRes = await client.query<{
        id: string;
        email: string;
        full_name: string | null;
      }>(
        `
        SELECT id, email, full_name
        FROM public.profiles
        WHERE lower(email) = $1
        LIMIT 1
        `,
        [input.email.toLowerCase()],
      );
      return profileRes.rows[0] ?? null;
    });

    if (!targetProfile) {
      throw new AppError(
        404,
        'USER_NOT_FOUND',
        'No registered CafePulse account found for this email. Ask them to sign up first.',
      );
    }

    const member = await withRlsContext(userId, async (client) => {
      const inserted = await client.query<{
        id: string;
        user_id: string;
        role: string;
        created_at: string;
      }>(
        `
        INSERT INTO public.restaurant_members (restaurant_id, user_id, role, invited_by)
        VALUES ($1, $2, $3, $4)
        RETURNING id, user_id, role, created_at
        `,
        [restaurantId, targetProfile.id, input.role, userId],
      );
      return inserted.rows[0]!;
    });

    res.status(201).json({
      member: {
        id: member.id,
        userId: member.user_id,
        role: member.role,
        email: targetProfile.email,
        fullName: targetProfile.full_name,
        createdAt: member.created_at,
      },
    });
  }),
);

const memberIdSchema = z.string().uuid();

restaurantsRouter.delete(
  '/:restaurantId/members/:memberId',
  requireAuth,
  requireRestaurantMember(['owner']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedMemberId = memberIdSchema.safeParse(req.params.memberId);

    if (!parsedMemberId.success) {
      throw new AppError(400, 'INVALID_MEMBER_ID', 'Invalid memberId UUID');
    }

    await withRlsContext(userId, async (client) => {
      const targetRes = await client.query<{ id: string; role: string }>(
        `
        SELECT id, role
        FROM public.restaurant_members
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [parsedMemberId.data, restaurantId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'Team member not found');
      }

      if (target.role === 'owner') {
        const ownerCountRes = await client.query<{ count: string }>(
          `
          SELECT count(*)::text AS count
          FROM public.restaurant_members
          WHERE restaurant_id = $1 AND role = 'owner'
          `,
          [restaurantId],
        );
        if (Number(ownerCountRes.rows[0]?.count ?? '0') <= 1) {
          throw new AppError(
            400,
            'LAST_OWNER_PROTECTED',
            'Cannot remove the last owner from the cafe workspace',
          );
        }
      }

      await client.query(
        'DELETE FROM public.restaurant_members WHERE id = $1 AND restaurant_id = $2',
        [parsedMemberId.data, restaurantId],
      );
    });

    res.status(204).send();
  }),
);
