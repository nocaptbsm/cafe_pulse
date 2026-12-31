import {
  attachedCouponInputSchema,
  lookupCouponSchema,
  normalizePhoneNumber,
  redeemCouponSchema,
  type RestaurantRole,
} from '@cafepulse/shared';
import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import {
  assertTenantRole,
  parseTenantRestaurantId,
  requireRestaurantMember,
} from '../middleware/tenant.js';

export const couponsRouter = Router({ mergeParams: true });

couponsRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        coupons: Array<{
          id: string;
          code: string;
          discountType: string;
          discountValue: number;
          description: string | null;
          minOrderAmount: number | null;
          validFrom: string;
          validUntil: string | null;
          maxRedemptions: number | null;
          isSingleUsePerCustomer: boolean;
          campaignName: string | null;
          redemptionCount: number;
          attributedRevenue: number;
          createdAt: string;
        }>;
      }>(
        `
        WITH membership AS (
          SELECT role
          FROM public.restaurant_members
          WHERE restaurant_id = $1 AND user_id = $2
          LIMIT 1
        ),
        cp_list AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', sub.id,
                'code', sub.code,
                'discountType', sub.discount_type,
                'discountValue', sub.discount_value,
                'description', sub.description,
                'minOrderAmount', sub.min_order_amount,
                'validFrom', sub.valid_from,
                'validUntil', sub.valid_until,
                'maxRedemptions', sub.max_redemptions,
                'isSingleUsePerCustomer', sub.is_single_use_per_customer,
                'campaignName', sub.campaign_name,
                'redemptionCount', sub.redemption_count,
                'attributedRevenue', sub.attributed_revenue,
                'createdAt', sub.created_at
              )
              ORDER BY sub.created_at DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              cp.id,
              cp.code,
              cp.discount_type,
              cp.discount_value::float8 AS discount_value,
              cp.description,
              cp.min_order_amount::float8 AS min_order_amount,
              cp.valid_from,
              cp.valid_until,
              cp.max_redemptions,
              cp.is_single_use_per_customer,
              camp.name AS campaign_name,
              count(cr.id)::int AS redemption_count,
              coalesce(sum(cr.order_amount), 0)::float8 AS attributed_revenue,
              cp.created_at
            FROM public.coupons cp
            LEFT JOIN public.campaigns camp ON camp.id = cp.campaign_id
            LEFT JOIN public.coupon_redemptions cr ON cr.coupon_id = cp.id
            WHERE cp.restaurant_id = $1
            GROUP BY cp.id, camp.name
            ORDER BY cp.created_at DESC
          ) sub
        )
        SELECT
          (SELECT role FROM membership) AS member_role,
          (SELECT items FROM cp_list) AS coupons
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);
      return { coupons: row?.coupons ?? [] };
    });

    res.json(payload);
  }),
);

couponsRouter.post(
  '/',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = attachedCouponInputSchema.parse(req.body);

    const created = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        code: string;
        discount_type: string;
        discount_value: string;
      }>(
        `
        INSERT INTO public.coupons (
          restaurant_id,
          code,
          discount_type,
          discount_value,
          description,
          min_order_amount,
          valid_until,
          max_redemptions,
          is_single_use_per_customer
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9)
        RETURNING id, code, discount_type, discount_value::text
        `,
        [
          restaurantId,
          input.code,
          input.discountType,
          input.discountValue,
          input.description ?? null,
          input.minOrderAmount ?? null,
          input.validUntil ?? null,
          input.maxRedemptions ?? null,
          input.isSingleUsePerCustomer,
        ],
      );
      return result.rows[0]!;
    });

    res.status(201).json({
      coupon: {
        id: created.id,
        code: created.code,
        discountType: created.discount_type,
        discountValue: Number(created.discount_value),
      },
    });
  }),
);

couponsRouter.post(
  '/lookup',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = lookupCouponSchema.parse(req.body);

    const lookup = await withRlsContext(userId, async (client) => {
      const couponRes = await client.query<{
        id: string;
        code: string;
        discount_type: string;
        discount_value: string;
        description: string | null;
        min_order_amount: string | null;
        valid_from: string;
        valid_until: string | null;
        max_redemptions: number | null;
        is_single_use_per_customer: boolean;
      }>(
        `
        SELECT
          id,
          code,
          discount_type,
          discount_value::text,
          description,
          min_order_amount::text,
          valid_from,
          valid_until,
          max_redemptions,
          is_single_use_per_customer
        FROM public.coupons
        WHERE restaurant_id = $1 AND upper(code) = $2
        LIMIT 1
        `,
        [restaurantId, input.code],
      );

      const coupon = couponRes.rows[0];
      if (!coupon) {
        throw new AppError(404, 'COUPON_NOT_FOUND', `No coupon found with code "${input.code}"`);
      }

      const countRes = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.coupon_redemptions WHERE coupon_id = $1 AND restaurant_id = $2',
        [coupon.id, restaurantId],
      );
      const totalRedemptions = Number(countRes.rows[0]?.count ?? '0');

      let customerMatch: { id: string; fullName: string | null; phoneE164: string; alreadyRedeemed: boolean } | null = null;
      if (input.phoneNumber) {
        const restRes = await client.query<{ default_country_code: string }>(
          'SELECT default_country_code FROM public.restaurants WHERE id = $1 LIMIT 1',
          [restaurantId],
        );
        const phone = normalizePhoneNumber(input.phoneNumber, restRes.rows[0]?.default_country_code ?? '+91');
        if (phone.valid && phone.e164) {
          const custRes = await client.query<{ id: string; full_name: string | null; phone_e164: string }>(
            'SELECT id, full_name, phone_e164 FROM public.customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1',
            [restaurantId, phone.e164],
          );
          if (custRes.rows[0]) {
            const usedRes = await client.query<{ id: string }>(
              'SELECT id FROM public.coupon_redemptions WHERE coupon_id = $1 AND customer_id = $2 LIMIT 1',
              [coupon.id, custRes.rows[0].id],
            );
            customerMatch = {
              id: custRes.rows[0].id,
              fullName: custRes.rows[0].full_name,
              phoneE164: custRes.rows[0].phone_e164,
              alreadyRedeemed: usedRes.rows.length > 0,
            };
          }
        }
      }

      const now = Date.now();
      const expired = coupon.valid_until ? new Date(coupon.valid_until).getTime() < now : false;
      const limitReached =
        coupon.max_redemptions !== null && totalRedemptions >= coupon.max_redemptions;
      const singleUseConflict = Boolean(
        coupon.is_single_use_per_customer && customerMatch?.alreadyRedeemed,
      );

      return {
        eligible: !expired && !limitReached && !singleUseConflict,
        reasons: [
          ...(expired ? ['Coupon has expired'] : []),
          ...(limitReached ? ['Maximum redemption limit reached'] : []),
          ...(singleUseConflict ? ['Customer has already redeemed this single-use coupon'] : []),
        ],
        coupon: {
          id: coupon.id,
          code: coupon.code,
          discountType: coupon.discount_type,
          discountValue: Number(coupon.discount_value),
          description: coupon.description,
          minOrderAmount: coupon.min_order_amount ? Number(coupon.min_order_amount) : null,
          validUntil: coupon.valid_until,
          maxRedemptions: coupon.max_redemptions,
          totalRedemptions,
        },
        customerMatch,
      };
    });

    res.json(lookup);
  }),
);

couponsRouter.post(
  '/redeem',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = redeemCouponSchema.parse(req.body);

    const redemption = await withRlsContext(userId, async (client) => {
      const couponRes = await client.query<{
        id: string;
        code: string;
        valid_until: string | null;
        max_redemptions: number | null;
        min_order_amount: string | null;
        is_single_use_per_customer: boolean;
      }>(
        `
        SELECT
          id,
          code,
          valid_until,
          max_redemptions,
          min_order_amount::text,
          is_single_use_per_customer
        FROM public.coupons
        WHERE restaurant_id = $1 AND upper(code) = $2
        FOR UPDATE
        `,
        [restaurantId, input.code],
      );
      const coupon = couponRes.rows[0];
      if (!coupon) {
        throw new AppError(404, 'COUPON_NOT_FOUND', `Coupon "${input.code}" not found`);
      }

      if (coupon.valid_until && new Date(coupon.valid_until).getTime() < Date.now()) {
        throw new AppError(400, 'COUPON_EXPIRED', 'This coupon has expired');
      }

      if (
        coupon.min_order_amount &&
        input.orderAmount !== undefined &&
        input.orderAmount !== null &&
        input.orderAmount < Number(coupon.min_order_amount)
      ) {
        throw new AppError(
          400,
          'MIN_ORDER_NOT_MET',
          `Minimum order amount of ${coupon.min_order_amount} is required`,
        );
      }

      if (coupon.max_redemptions !== null) {
        const countRes = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM public.coupon_redemptions WHERE coupon_id = $1 AND restaurant_id = $2',
          [coupon.id, restaurantId],
        );
        if (Number(countRes.rows[0]?.count ?? '0') >= coupon.max_redemptions) {
          throw new AppError(409, 'MAX_REDEMPTIONS_REACHED', 'Coupon redemption limit has been reached');
        }
      }

      let customerId: string | null = null;
      if (input.phoneNumber) {
        const restRes = await client.query<{ default_country_code: string }>(
          'SELECT default_country_code FROM public.restaurants WHERE id = $1 LIMIT 1',
          [restaurantId],
        );
        const phone = normalizePhoneNumber(input.phoneNumber, restRes.rows[0]?.default_country_code ?? '+91');
        if (!phone.valid || !phone.e164) {
          throw new AppError(400, 'INVALID_PHONE', phone.reason ?? 'Invalid customer phone number');
        }
        const custRes = await client.query<{ id: string }>(
          'SELECT id FROM public.customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1',
          [restaurantId, phone.e164],
        );
        customerId = custRes.rows[0]?.id ?? null;

        if (customerId && coupon.is_single_use_per_customer) {
          const prevRes = await client.query<{ id: string }>(
            'SELECT id FROM public.coupon_redemptions WHERE coupon_id = $1 AND customer_id = $2 LIMIT 1',
            [coupon.id, customerId],
          );
          if (prevRes.rows.length > 0) {
            throw new AppError(
              409,
              'ALREADY_REDEEMED',
              'This guest has already redeemed this single-use coupon',
            );
          }
        }
      }

      const insertRes = await client.query<{
        id: string;
        coupon_id: string;
        customer_id: string | null;
        order_amount: string | null;
        redeemed_at: string;
      }>(
        `
        INSERT INTO public.coupon_redemptions (
          restaurant_id,
          coupon_id,
          customer_id,
          redemption_source,
          order_amount,
          redeemed_by,
          notes
        )
        VALUES ($1, $2, $3, 'staff_manual', $4, $5, $6)
        RETURNING id, coupon_id, customer_id, order_amount::text, redeemed_at
        `,
        [
          restaurantId,
          coupon.id,
          customerId,
          input.orderAmount ?? null,
          userId,
          input.notes ?? null,
        ],
      );

      const row = insertRes.rows[0]!;
      return {
        id: row.id,
        couponId: row.coupon_id,
        code: coupon.code,
        customerId: row.customer_id,
        orderAmount: row.order_amount ? Number(row.order_amount) : null,
        redeemedAt: row.redeemed_at,
      };
    });

    res.status(201).json({ redemption });
  }),
);
