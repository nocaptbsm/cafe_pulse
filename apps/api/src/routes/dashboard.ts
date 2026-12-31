import type { RestaurantRole } from '@cafepulse/shared';
import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { assertTenantRole, parseTenantRestaurantId } from '../middleware/tenant.js';

export const dashboardRouter = Router({ mergeParams: true });

dashboardRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        restaurant_row: {
          id: string;
          name: string;
          cafe_type: string;
          currency_code: string;
          default_country_code: string;
          timezone: string;
          analytics_scope: string;
          subscription_tier: string;
          messaging_cooldown_hours: number;
        } | null;
        customer_counts: {
          total: number;
          opted_in: number;
          pending: number;
          opted_out: number;
        };
        order_counts: {
          total_orders: number;
          total_revenue: number;
        };
        total_campaigns: number;
        active_automations: number;
        whatsapp_row: {
          connection_status: string;
          provider_mode: string;
          display_phone_number: string | null;
        } | null;
        segments: Array<{
          id: string;
          key: string;
          name: string;
          description: string | null;
          suggestedStrategy: string | null;
          customerCount: number;
        }>;
        recent_imports: Array<{
          id: string;
          fileName: string;
          datasetType: string;
          status: string;
          totalRows: number;
          importedCustomersCount: number;
          importedOrdersCount: number;
          createdAt: string;
        }>;
        top_items: Array<{
          itemName: string;
          totalQuantity: number;
          orderMentions: number;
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
          SELECT
            id,
            name,
            cafe_type,
            trim(currency_code) AS currency_code,
            default_country_code,
            timezone,
            analytics_scope,
            subscription_tier,
            messaging_cooldown_hours
          FROM public.restaurants
          WHERE id = $1
          LIMIT 1
        ),
        c_counts AS (
          SELECT
            count(*)::int AS total,
            count(*) FILTER (WHERE consent_status = 'opted_in')::int AS opted_in,
            count(*) FILTER (WHERE consent_status = 'pending')::int AS pending,
            count(*) FILTER (WHERE consent_status = 'opted_out')::int AS opted_out
          FROM public.customers
          WHERE restaurant_id = $1
        ),
        o_counts AS (
          SELECT
            count(*)::int AS total_orders,
            coalesce(sum(order_amount), 0)::float8 AS total_revenue
          FROM public.orders
          WHERE restaurant_id = $1
        ),
        camp_counts AS (
          SELECT count(*)::int AS total_campaigns
          FROM public.campaigns
          WHERE restaurant_id = $1
        ),
        auto_counts AS (
          SELECT count(*)::int AS active_automations
          FROM public.automation_rules
          WHERE restaurant_id = $1 AND is_active = true
        ),
        wa AS (
          SELECT connection_status, provider_mode, display_phone_number
          FROM public.whatsapp_accounts
          WHERE restaurant_id = $1
          LIMIT 1
        ),
        segs AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', id,
                'key', key,
                'name', name,
                'description', description,
                'suggestedStrategy', suggested_strategy,
                'customerCount', customer_count
              )
              ORDER BY is_system DESC, created_at ASC
            ),
            '[]'::json
          ) AS items
          FROM public.customer_segments
          WHERE restaurant_id = $1
        ),
        rec_imp AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', sub.id,
                'fileName', sub.file_name,
                'datasetType', sub.dataset_type,
                'status', sub.status,
                'totalRows', sub.total_rows,
                'importedCustomersCount', sub.imported_customers_count,
                'importedOrdersCount', sub.imported_orders_count,
                'createdAt', sub.created_at
              )
              ORDER BY sub.created_at DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              id,
              file_name,
              dataset_type,
              status,
              total_rows,
              imported_customers_count,
              imported_orders_count,
              created_at
            FROM public.import_batches
            WHERE restaurant_id = $1
            ORDER BY created_at DESC
            LIMIT 5
          ) sub
        ),
        top_it AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'itemName', sub.item_name,
                'totalQuantity', sub.total_qty,
                'orderMentions', sub.order_mentions
              )
              ORDER BY sub.total_qty DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              oi.item_name,
              coalesce(sum(oi.quantity), 0)::float8 AS total_qty,
              count(DISTINCT oi.order_id)::int AS order_mentions
            FROM public.order_items oi
            WHERE oi.restaurant_id = $1
            GROUP BY oi.item_name
            ORDER BY sum(oi.quantity) DESC
            LIMIT 5
          ) sub
        )
        SELECT
          (SELECT role FROM membership) AS member_role,
          (SELECT row_to_json(rest) FROM rest) AS restaurant_row,
          (SELECT row_to_json(c_counts) FROM c_counts) AS customer_counts,
          (SELECT row_to_json(o_counts) FROM o_counts) AS order_counts,
          (SELECT total_campaigns FROM camp_counts) AS total_campaigns,
          (SELECT active_automations FROM auto_counts) AS active_automations,
          (SELECT row_to_json(wa) FROM wa) AS whatsapp_row,
          (SELECT items FROM segs) AS segments,
          (SELECT items FROM rec_imp) AS recent_imports,
          (SELECT items FROM top_it) AS top_items
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      const role = assertTenantRole(row?.member_role);
      const rest = row!.restaurant_row!;
      const cCounts = row!.customer_counts;
      const oCounts = row!.order_counts;
      const wa = row!.whatsapp_row;

      const totalCustomers = cCounts.total;
      const totalOrders = oCounts.total_orders;
      const totalRevenue = oCounts.total_revenue;
      const totalCampaigns = row!.total_campaigns;
      const activeAutomations = row!.active_automations;

      return {
        restaurant: {
          id: rest.id,
          name: rest.name,
          cafeType: rest.cafe_type,
          currencyCode: rest.currency_code,
          defaultCountryCode: rest.default_country_code,
          timezone: rest.timezone,
          analyticsScope: rest.analytics_scope,
          subscriptionTier: rest.subscription_tier,
          messagingCooldownHours: rest.messaging_cooldown_hours,
          role,
        },
        counts: {
          totalCustomers,
          optedInCustomers: cCounts.opted_in,
          pendingConsentCustomers: cCounts.pending,
          optedOutCustomers: cCounts.opted_out,
          totalOrders,
          totalRevenue: totalOrders > 0 ? Math.round(totalRevenue * 100) / 100 : null,
          averageOrderValue:
            totalOrders > 0 ? Math.round((totalRevenue / totalOrders) * 100) / 100 : null,
          totalCampaigns,
          activeAutomations,
        },
        topItems: row!.top_items,
        whatsapp: {
          connectionStatus: wa?.connection_status ?? 'not_configured',
          providerMode: wa?.provider_mode ?? 'mock',
          displayPhoneNumber: wa?.display_phone_number ?? null,
        },
        onboardingChecklist: {
          workspaceCreated: true,
          datasetImported: totalCustomers > 0,
          transactionsConnected: totalOrders > 0,
          whatsappConnected: wa?.connection_status === 'connected',
          firstCampaignSent: totalCampaigns > 0,
        },
        segments: row!.segments,
        recentImports: row!.recent_imports,
      };
    });

    res.json(payload);
  }),
);
