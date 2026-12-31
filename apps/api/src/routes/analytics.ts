import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRestaurantMember } from '../middleware/tenant.js';

export const analyticsRouter = Router({ mergeParams: true });

analyticsRouter.get(
  '/',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const restRes = await client.query<{ analytics_scope: string; currency_code: string }>(
        'SELECT analytics_scope, currency_code FROM public.restaurants WHERE id = $1 LIMIT 1',
        [restaurantId],
      );
      const rest = restRes.rows[0]!;

      const funnelRes = await client.query<{
        total_logs: string;
        sent: string;
        delivered: string;
        read: string;
        failed: string;
        skipped_opt_out: string;
        skipped_cooldown: string;
      }>(
        `
        SELECT
          count(*)::text AS total_logs,
          count(*) FILTER (WHERE status IN ('sent', 'delivered', 'read'))::text AS sent,
          count(*) FILTER (WHERE status IN ('delivered', 'read'))::text AS delivered,
          count(*) FILTER (WHERE status = 'read')::text AS read,
          count(*) FILTER (WHERE status = 'failed')::text AS failed,
          count(*) FILTER (WHERE status = 'skipped_opt_out')::text AS skipped_opt_out,
          count(*) FILTER (WHERE status = 'skipped_cooldown')::text AS skipped_cooldown
        FROM public.message_logs
        WHERE restaurant_id = $1
        `,
        [restaurantId],
      );

      const couponAttrRes = await client.query<{
        total_redemptions: string;
        staff_manual_redemptions: string;
        pos_match_redemptions: string;
        unique_redeeming_customers: string;
        direct_attributed_revenue: string;
      }>(
        `
        SELECT
          count(*)::text AS total_redemptions,
          count(*) FILTER (WHERE redemption_source = 'staff_manual')::text AS staff_manual_redemptions,
          count(*) FILTER (WHERE redemption_source = 'pos_import_match')::text AS pos_match_redemptions,
          count(DISTINCT customer_id)::text AS unique_redeeming_customers,
          coalesce(sum(order_amount), 0)::text AS direct_attributed_revenue
        FROM public.coupon_redemptions
        WHERE restaurant_id = $1
        `,
        [restaurantId],
      );

      const windowedAttrRes = await client.query<{
        windowed_orders_count: string;
        windowed_customers_count: string;
        windowed_revenue: string;
      }>(
        `
        SELECT
          count(DISTINCT o.id)::text AS windowed_orders_count,
          count(DISTINCT o.customer_id)::text AS windowed_customers_count,
          coalesce(sum(o.order_amount), 0)::text AS windowed_revenue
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
        `,
        [restaurantId],
      );

      const retentionRes = await client.query<{
        total_customers: string;
        basic_only_customers: string;
        transaction_customers: string;
        single_visit_customers: string;
        repeat_customers: string;
        total_revenue: string;
        total_orders: string;
      }>(
        `
        SELECT
          count(c.id)::text AS total_customers,
          count(c.id) FILTER (WHERE c.analytics_scope = 'basic_only')::text AS basic_only_customers,
          count(c.id) FILTER (WHERE c.analytics_scope = 'transactions')::text AS transaction_customers,
          count(cm.customer_id) FILTER (WHERE cm.order_count = 1)::text AS single_visit_customers,
          count(cm.customer_id) FILTER (WHERE cm.order_count >= 2)::text AS repeat_customers,
          coalesce(sum(cm.total_spent), 0)::text AS total_revenue,
          coalesce(sum(cm.order_count), 0)::text AS total_orders
        FROM public.customers c
        LEFT JOIN public.customer_metrics cm ON cm.customer_id = c.id
        WHERE c.restaurant_id = $1
        `,
        [restaurantId],
      );

      const monthlyRes = await client.query<{
        month_key: string;
        orders_count: string;
        unique_guests: string;
        repeat_guests: string;
        revenue: string;
      }>(
        `
        SELECT
          to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month_key,
          count(o.id)::text AS orders_count,
          count(DISTINCT o.customer_id)::text AS unique_guests,
          count(DISTINCT o.customer_id) FILTER (
            WHERE cm.first_order_at < date_trunc('month', o.order_date)
          )::text AS repeat_guests,
          coalesce(sum(o.order_amount), 0)::text AS revenue
        FROM public.orders o
        LEFT JOIN public.customer_metrics cm ON cm.customer_id = o.customer_id
        WHERE o.restaurant_id = $1
        GROUP BY date_trunc('month', o.order_date)
        ORDER BY date_trunc('month', o.order_date) DESC
        LIMIT 12
        `,
        [restaurantId],
      );

      const segmentBreakdownRes = await client.query<{
        key: string;
        name: string;
        customer_count: number;
        total_spend: string;
        avg_aov: string;
        opted_in_count: string;
      }>(
        `
        SELECT
          cs.key,
          cs.name,
          cs.customer_count,
          coalesce(sum(cm.total_spent), 0)::text AS total_spend,
          coalesce(avg(cm.aov), 0)::text AS avg_aov,
          count(c.id) FILTER (WHERE c.consent_status = 'opted_in')::text AS opted_in_count
        FROM public.customer_segments cs
        LEFT JOIN public.segment_members sm ON sm.segment_id = cs.id
        LEFT JOIN public.customer_metrics cm ON cm.customer_id = sm.customer_id
        LEFT JOIN public.customers c ON c.id = sm.customer_id
        WHERE cs.restaurant_id = $1
        GROUP BY cs.id
        ORDER BY cs.is_system DESC, cs.customer_count DESC
        `,
        [restaurantId],
      );

      const campaignPerfRes = await client.query<{
        id: string;
        name: string;
        status: string;
        sent_count: string;
        delivered_count: string;
        read_count: string;
        redemption_count: string;
        attributed_revenue: string;
      }>(
        `
        SELECT
          c.id,
          c.name,
          c.status,
          count(DISTINCT ml.id) FILTER (WHERE ml.status IN ('sent', 'delivered', 'read'))::text AS sent_count,
          count(DISTINCT ml.id) FILTER (WHERE ml.status IN ('delivered', 'read'))::text AS delivered_count,
          count(DISTINCT ml.id) FILTER (WHERE ml.status = 'read')::text AS read_count,
          count(DISTINCT cr.id)::text AS redemption_count,
          coalesce(sum(DISTINCT cr_rev.rev), 0)::text AS attributed_revenue
        FROM public.campaigns c
        LEFT JOIN public.message_logs ml ON ml.campaign_id = c.id
        LEFT JOIN public.coupons cp ON cp.campaign_id = c.id
        LEFT JOIN public.coupon_redemptions cr ON cr.coupon_id = cp.id
        LEFT JOIN LATERAL (
          SELECT coalesce(sum(order_amount), 0) AS rev
          FROM public.coupon_redemptions cr2
          JOIN public.coupons cp2 ON cp2.id = cr2.coupon_id
          WHERE cp2.campaign_id = c.id
        ) cr_rev ON true
        WHERE c.restaurant_id = $1
        GROUP BY c.id
        ORDER BY c.created_at DESC
        LIMIT 15
        `,
        [restaurantId],
      );

      const f = funnelRes.rows[0]!;
      const sentNum = Number(f.sent);
      const deliveredNum = Number(f.delivered);
      const readNum = Number(f.read);

      const r = retentionRes.rows[0]!;
      const txCustomers = Number(r.transaction_customers);
      const repeatCustomers = Number(r.repeat_customers);

      const ca = couponAttrRes.rows[0]!;
      const wa = windowedAttrRes.rows[0]!;

      return {
        analyticsScope: rest.analytics_scope,
        currencyCode: rest.currency_code.trim(),
        messagingFunnel: {
          totalLogs: Number(f.total_logs),
          sent: sentNum,
          delivered: deliveredNum,
          read: readNum,
          failed: Number(f.failed),
          skippedOptOut: Number(f.skipped_opt_out),
          skippedCooldown: Number(f.skipped_cooldown),
          deliveryRatePct: sentNum > 0 ? Math.round((deliveredNum / sentNum) * 1000) / 10 : null,
          readRatePct: sentNum > 0 ? Math.round((readNum / sentNum) * 1000) / 10 : null,
        },
        attribution: {
          directCoupon: {
            totalRedemptions: Number(ca.total_redemptions),
            staffManualRedemptions: Number(ca.staff_manual_redemptions),
            posMatchRedemptions: Number(ca.pos_match_redemptions),
            uniqueCustomers: Number(ca.unique_redeeming_customers),
            attributedRevenue: Math.round(Number(ca.direct_attributed_revenue) * 100) / 100,
          },
          windowedReturn14d: {
            ordersCount: Number(wa.windowed_orders_count),
            uniqueCustomers: Number(wa.windowed_customers_count),
            estimatedRevenue: Math.round(Number(wa.windowed_revenue) * 100) / 100,
            methodologyNote:
              'Orders placed within 14 days after a WhatsApp campaign/automation send that did not redeem a tracked coupon code.',
          },
        },
        retention: {
          totalCustomers: Number(r.total_customers),
          basicOnlyCustomers: Number(r.basic_only_customers),
          transactionCustomers: txCustomers,
          singleVisitCustomers: Number(r.single_visit_customers),
          repeatCustomers,
          repeatPurchaseRatePct:
            txCustomers > 0 ? Math.round((repeatCustomers / txCustomers) * 1000) / 10 : null,
          totalOrders: Number(r.total_orders),
          totalRevenue: txCustomers > 0 ? Math.round(Number(r.total_revenue) * 100) / 100 : null,
        },
        monthlyTrends: monthlyRes.rows.reverse().map((m) => ({
          month: m.month_key,
          ordersCount: Number(m.orders_count),
          uniqueGuests: Number(m.unique_guests),
          repeatGuests: Number(m.repeat_guests),
          revenue: Math.round(Number(m.revenue) * 100) / 100,
        })),
        segments: segmentBreakdownRes.rows.map((s) => ({
          key: s.key,
          name: s.name,
          customerCount: s.customer_count,
          optedInCount: Number(s.opted_in_count),
          totalSpend: Math.round(Number(s.total_spend) * 100) / 100,
          averageAov: Math.round(Number(s.avg_aov) * 100) / 100,
        })),
        campaignPerformance: campaignPerfRes.rows.map((cp) => ({
          id: cp.id,
          name: cp.name,
          status: cp.status,
          sent: Number(cp.sent_count),
          delivered: Number(cp.delivered_count),
          read: Number(cp.read_count),
          redemptions: Number(cp.redemption_count),
          attributedRevenue: Math.round(Number(cp.attributed_revenue) * 100) / 100,
        })),
      };
    });

    res.json(payload);
  }),
);
