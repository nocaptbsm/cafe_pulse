import type { RestaurantRole } from '@cafepulse/shared';
import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { assertTenantRole, parseTenantRestaurantId } from '../middleware/tenant.js';

export const analyticsRouter = Router({ mergeParams: true });

analyticsRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        rest: { analytics_scope: string; currency_code: string } | null;
        funnel: {
          total_logs: number;
          sent: number;
          delivered: number;
          read: number;
          failed: number;
          skipped_opt_out: number;
          skipped_cooldown: number;
        };
        coupon_attr: {
          total_redemptions: number;
          staff_manual_redemptions: number;
          pos_match_redemptions: number;
          unique_redeeming_customers: number;
          direct_attributed_revenue: number;
        };
        windowed_attr: {
          windowed_orders_count: number;
          windowed_customers_count: number;
          windowed_revenue: number;
        };
        retention: {
          total_customers: number;
          basic_only_customers: number;
          transaction_customers: number;
          single_visit_customers: number;
          repeat_customers: number;
          total_revenue: number;
          total_orders: number;
        };
        monthly_trends: Array<{
          month: string;
          ordersCount: number;
          uniqueGuests: number;
          repeatGuests: number;
          revenue: number;
        }>;
        segments: Array<{
          key: string;
          name: string;
          customerCount: number;
          optedInCount: number;
          totalSpend: number;
          averageAov: number;
        }>;
        campaign_performance: Array<{
          id: string;
          name: string;
          status: string;
          sent: number;
          delivered: number;
          read: number;
          redemptions: number;
          attributedRevenue: number;
        }>;
      }>(
        `
        WITH membership AS (
          SELECT role
          FROM public.restaurant_members
          WHERE restaurant_id = $1 AND user_id = $2
          LIMIT 1
        ),
        rest AS (
          SELECT analytics_scope, trim(currency_code) AS currency_code
          FROM public.restaurants
          WHERE id = $1
          LIMIT 1
        ),
        funnel AS (
          SELECT
            count(*)::int AS total_logs,
            count(*) FILTER (WHERE status IN ('sent', 'delivered', 'read'))::int AS sent,
            count(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered,
            count(*) FILTER (WHERE status = 'read')::int AS read,
            count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE status = 'skipped_opt_out')::int AS skipped_opt_out,
            count(*) FILTER (WHERE status = 'skipped_cooldown')::int AS skipped_cooldown
          FROM public.message_logs
          WHERE restaurant_id = $1
        ),
        coupon_attr AS (
          SELECT
            count(*)::int AS total_redemptions,
            count(*) FILTER (WHERE redemption_source = 'staff_manual')::int AS staff_manual_redemptions,
            count(*) FILTER (WHERE redemption_source = 'pos_import_match')::int AS pos_match_redemptions,
            count(DISTINCT customer_id)::int AS unique_redeeming_customers,
            coalesce(sum(order_amount), 0)::float8 AS direct_attributed_revenue
          FROM public.coupon_redemptions
          WHERE restaurant_id = $1
        ),
        windowed_attr AS (
          SELECT
            count(DISTINCT o.id)::int AS windowed_orders_count,
            count(DISTINCT o.customer_id)::int AS windowed_customers_count,
            coalesce(sum(o.order_amount), 0)::float8 AS windowed_revenue
          FROM public.orders o
          WHERE o.restaurant_id = $1
            AND NOT EXISTS (
              SELECT 1 FROM public.coupon_redemptions cr
              WHERE cr.order_id = o.id AND cr.restaurant_id = $1
            )
            AND EXISTS (
              SELECT 1 FROM public.message_logs ml
              WHERE ml.restaurant_id = $1
                AND ml.customer_id = o.customer_id
                AND ml.status IN ('sent', 'delivered', 'read')
                AND ml.sent_at IS NOT NULL
                AND o.order_date > ml.sent_at
                AND o.order_date <= ml.sent_at + interval '14 days'
            )
        ),
        retention AS (
          SELECT
            count(c.id)::int AS total_customers,
            count(c.id) FILTER (WHERE c.analytics_scope = 'basic_only')::int AS basic_only_customers,
            count(c.id) FILTER (WHERE c.analytics_scope = 'transactions')::int AS transaction_customers,
            count(cm.customer_id) FILTER (WHERE cm.order_count = 1)::int AS single_visit_customers,
            count(cm.customer_id) FILTER (WHERE cm.order_count >= 2)::int AS repeat_customers,
            coalesce(sum(cm.total_spent), 0)::float8 AS total_revenue,
            coalesce(sum(cm.order_count), 0)::int AS total_orders
          FROM public.customers c
          LEFT JOIN public.customer_metrics cm ON cm.customer_id = c.id
          WHERE c.restaurant_id = $1
        ),
        monthly AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'month', to_char(sub.month_start, 'YYYY-MM'),
                'ordersCount', sub.orders_count,
                'uniqueGuests', sub.unique_guests,
                'repeatGuests', sub.repeat_guests,
                'revenue', round(sub.revenue::numeric, 2)::float8
              )
              ORDER BY sub.month_start ASC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              date_trunc('month', o.order_date) AS month_start,
              count(o.id)::int AS orders_count,
              count(DISTINCT o.customer_id)::int AS unique_guests,
              count(DISTINCT o.customer_id) FILTER (
                WHERE cm.first_order_at < date_trunc('month', o.order_date)
              )::int AS repeat_guests,
              coalesce(sum(o.order_amount), 0)::float8 AS revenue
            FROM public.orders o
            LEFT JOIN public.customer_metrics cm ON cm.customer_id = o.customer_id
            WHERE o.restaurant_id = $1
            GROUP BY date_trunc('month', o.order_date)
            ORDER BY date_trunc('month', o.order_date) DESC
            LIMIT 12
          ) sub
        ),
        seg_bd AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'key', sub.key,
                'name', sub.name,
                'customerCount', sub.customer_count,
                'optedInCount', sub.opted_in_count,
                'totalSpend', round(sub.total_spend::numeric, 2)::float8,
                'averageAov', round(sub.avg_aov::numeric, 2)::float8
              )
              ORDER BY sub.is_system DESC, sub.customer_count DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              cs.key,
              cs.name,
              cs.is_system,
              cs.customer_count,
              coalesce(sum(cm.total_spent), 0)::float8 AS total_spend,
              coalesce(avg(cm.aov), 0)::float8 AS avg_aov,
              count(c.id) FILTER (WHERE c.consent_status = 'opted_in')::int AS opted_in_count
            FROM public.customer_segments cs
            LEFT JOIN public.segment_members sm ON sm.segment_id = cs.id
            LEFT JOIN public.customer_metrics cm ON cm.customer_id = sm.customer_id
            LEFT JOIN public.customers c ON c.id = sm.customer_id
            WHERE cs.restaurant_id = $1
            GROUP BY cs.id
          ) sub
        ),
        camp_perf AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', sub.id,
                'name', sub.name,
                'status', sub.status,
                'sent', sub.sent_count,
                'delivered', sub.delivered_count,
                'read', sub.read_count,
                'redemptions', sub.redemption_count,
                'attributedRevenue', round(sub.attributed_revenue::numeric, 2)::float8
              )
              ORDER BY sub.created_at DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              c.id,
              c.name,
              c.status,
              c.created_at,
              coalesce(ml_stats.sent_count, 0)::int AS sent_count,
              coalesce(ml_stats.delivered_count, 0)::int AS delivered_count,
              coalesce(ml_stats.read_count, 0)::int AS read_count,
              coalesce(cp_stats.redemption_count, 0)::int AS redemption_count,
              coalesce(cp_stats.attributed_revenue, 0)::float8 AS attributed_revenue
            FROM public.campaigns c
            LEFT JOIN LATERAL (
              SELECT
                count(*) FILTER (WHERE status IN ('sent', 'delivered', 'read')) AS sent_count,
                count(*) FILTER (WHERE status IN ('delivered', 'read')) AS delivered_count,
                count(*) FILTER (WHERE status = 'read') AS read_count
              FROM public.message_logs ml
              WHERE ml.campaign_id = c.id
            ) ml_stats ON true
            LEFT JOIN LATERAL (
              SELECT
                count(cr.id) AS redemption_count,
                coalesce(sum(cr.order_amount), 0) AS attributed_revenue
              FROM public.coupons cp
              JOIN public.coupon_redemptions cr ON cr.coupon_id = cp.id
              WHERE cp.campaign_id = c.id
            ) cp_stats ON true
            WHERE c.restaurant_id = $1
            ORDER BY c.created_at DESC
            LIMIT 15
          ) sub
        )
        SELECT
          (SELECT role FROM membership) AS member_role,
          (SELECT row_to_json(rest) FROM rest) AS rest,
          (SELECT row_to_json(funnel) FROM funnel) AS funnel,
          (SELECT row_to_json(coupon_attr) FROM coupon_attr) AS coupon_attr,
          (SELECT row_to_json(windowed_attr) FROM windowed_attr) AS windowed_attr,
          (SELECT row_to_json(retention) FROM retention) AS retention,
          (SELECT items FROM monthly) AS monthly_trends,
          (SELECT items FROM seg_bd) AS segments,
          (SELECT items FROM camp_perf) AS campaign_performance
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);

      const rest = row!.rest!;
      const f = row!.funnel;
      const sentNum = f.sent;
      const deliveredNum = f.delivered;
      const readNum = f.read;

      const r = row!.retention;
      const txCustomers = r.transaction_customers;
      const repeatCustomers = r.repeat_customers;

      const ca = row!.coupon_attr;
      const wa = row!.windowed_attr;

      return {
        analyticsScope: rest.analytics_scope,
        currencyCode: rest.currency_code,
        messagingFunnel: {
          totalLogs: f.total_logs,
          sent: sentNum,
          delivered: deliveredNum,
          read: readNum,
          failed: f.failed,
          skippedOptOut: f.skipped_opt_out,
          skippedCooldown: f.skipped_cooldown,
          deliveryRatePct: sentNum > 0 ? Math.round((deliveredNum / sentNum) * 1000) / 10 : null,
          readRatePct: sentNum > 0 ? Math.round((readNum / sentNum) * 1000) / 10 : null,
        },
        attribution: {
          directCoupon: {
            totalRedemptions: ca.total_redemptions,
            staffManualRedemptions: ca.staff_manual_redemptions,
            posMatchRedemptions: ca.pos_match_redemptions,
            uniqueCustomers: ca.unique_redeeming_customers,
            attributedRevenue: Math.round(ca.direct_attributed_revenue * 100) / 100,
          },
          windowedReturn14d: {
            ordersCount: wa.windowed_orders_count,
            uniqueCustomers: wa.windowed_customers_count,
            estimatedRevenue: Math.round(wa.windowed_revenue * 100) / 100,
            methodologyNote:
              'Orders placed within 14 days after a WhatsApp campaign/automation send that did not redeem a tracked coupon code.',
          },
        },
        retention: {
          totalCustomers: r.total_customers,
          basicOnlyCustomers: r.basic_only_customers,
          transactionCustomers: txCustomers,
          singleVisitCustomers: r.single_visit_customers,
          repeatCustomers,
          repeatPurchaseRatePct:
            txCustomers > 0 ? Math.round((repeatCustomers / txCustomers) * 1000) / 10 : null,
          totalOrders: r.total_orders,
          totalRevenue: txCustomers > 0 ? Math.round(r.total_revenue * 100) / 100 : null,
        },
        monthlyTrends: row!.monthly_trends,
        segments: row!.segments,
        campaignPerformance: row!.campaign_performance,
      };
    });

    res.json(payload);
  }),
);
