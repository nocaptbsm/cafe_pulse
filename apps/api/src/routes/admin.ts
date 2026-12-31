import { updateSubscriptionTierSchema } from '@cafepulse/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requirePlatformAdmin } from '../middleware/admin.js';
import { requireAuth } from '../middleware/auth.js';

export const adminRouter = Router();

const restaurantIdSchema = z.string().uuid();

adminRouter.get(
  '/overview',
  requireAuth,
  requirePlatformAdmin,
  asyncHandler(async (_req, res) => {
    const data = await withSystemContext(async (client) => {
      const summaryRes = await client.query<{
        total_restaurants: string;
        total_customers: string;
        total_orders: string;
        total_messages_sent: string;
        failed_messages: string;
        failed_imports: string;
      }>(`
        SELECT
          (SELECT count(*) FROM public.restaurants)::text AS total_restaurants,
          (SELECT count(*) FROM public.customers)::text AS total_customers,
          (SELECT count(*) FROM public.orders)::text AS total_orders,
          (SELECT count(*) FROM public.message_logs WHERE status IN ('sent', 'delivered', 'read'))::text AS total_messages_sent,
          (SELECT count(*) FROM public.message_logs WHERE status = 'failed')::text AS failed_messages,
          (SELECT count(*) FROM public.import_batches WHERE status = 'failed' OR error_rows > 0)::text AS failed_imports
      `);

      const tenantsRes = await client.query<{
        id: string;
        name: string;
        cafe_type: string;
        subscription_tier: string;
        analytics_scope: string;
        customer_count: string;
        order_count: string;
        sent_messages: string;
        wa_status: string | null;
        wa_mode: string | null;
        created_at: string;
      }>(`
        SELECT
          r.id,
          r.name,
          r.cafe_type,
          r.subscription_tier,
          r.analytics_scope,
          (SELECT count(*) FROM public.customers c WHERE c.restaurant_id = r.id)::text AS customer_count,
          (SELECT count(*) FROM public.orders o WHERE o.restaurant_id = r.id)::text AS order_count,
          (SELECT count(*) FROM public.message_logs ml WHERE ml.restaurant_id = r.id AND ml.status IN ('sent', 'delivered', 'read'))::text AS sent_messages,
          wa.connection_status AS wa_status,
          wa.provider_mode AS wa_mode,
          r.created_at
        FROM public.restaurants r
        LEFT JOIN public.whatsapp_accounts wa ON wa.restaurant_id = r.id
        ORDER BY r.created_at DESC
      `);

      const alertsRes = await client.query<{
        kind: string;
        restaurant_name: string;
        detail: string;
        created_at: string;
      }>(`
        (
          SELECT
            'message_failure' AS kind,
            r.name AS restaurant_name,
            coalesce(ml.error_message, ml.error_code, 'WhatsApp send failed') AS detail,
            ml.created_at
          FROM public.message_logs ml
          JOIN public.restaurants r ON r.id = ml.restaurant_id
          WHERE ml.status = 'failed'
          ORDER BY ml.created_at DESC
          LIMIT 15
        )
        UNION ALL
        (
          SELECT
            'import_issues' AS kind,
            r.name AS restaurant_name,
            ib.file_name || ' (' || ib.error_rows || ' error rows)' AS detail,
            ib.created_at
          FROM public.import_batches ib
          JOIN public.restaurants r ON r.id = ib.restaurant_id
          WHERE ib.status = 'failed' OR ib.error_rows > 0
          ORDER BY ib.created_at DESC
          LIMIT 15
        )
        ORDER BY created_at DESC
        LIMIT 25
      `);

      const s = summaryRes.rows[0]!;
      return {
        summary: {
          totalRestaurants: Number(s.total_restaurants),
          totalCustomers: Number(s.total_customers),
          totalOrders: Number(s.total_orders),
          totalMessagesSent: Number(s.total_messages_sent),
          failedMessages: Number(s.failed_messages),
          importsWithErrors: Number(s.failed_imports),
        },
        restaurants: tenantsRes.rows.map((t) => ({
          id: t.id,
          name: t.name,
          cafeType: t.cafe_type,
          subscriptionTier: t.subscription_tier,
          analyticsScope: t.analytics_scope,
          customerCount: Number(t.customer_count),
          orderCount: Number(t.order_count),
          sentMessages: Number(t.sent_messages),
          whatsappStatus: t.wa_status ?? 'not_configured',
          whatsappMode: t.wa_mode ?? 'mock',
          createdAt: t.created_at,
        })),
        recentAlerts: alertsRes.rows.map((a) => ({
          kind: a.kind,
          restaurantName: a.restaurant_name,
          detail: a.detail,
          createdAt: a.created_at,
        })),
      };
    });

    res.json(data);
  }),
);

adminRouter.patch(
  '/restaurants/:restaurantId/subscription',
  requireAuth,
  requirePlatformAdmin,
  asyncHandler(async (req, res) => {
    const parsedId = restaurantIdSchema.safeParse(req.params.restaurantId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_RESTAURANT_ID', 'Invalid restaurantId UUID');
    }

    const { subscriptionTier } = updateSubscriptionTierSchema.parse(req.body);

    const updated = await withSystemContext(async (client) => {
      const r = await client.query<{ id: string; subscription_tier: string }>(
        `
        UPDATE public.restaurants
        SET subscription_tier = $2
        WHERE id = $1
        RETURNING id, subscription_tier
        `,
        [parsedId.data, subscriptionTier],
      );
      return r.rows[0] ?? null;
    });

    if (!updated) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Cafe workspace not found');
    }

    res.json({
      restaurant: {
        id: updated.id,
        subscriptionTier: updated.subscription_tier,
      },
    });
  }),
);
