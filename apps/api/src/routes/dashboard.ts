import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRestaurantMember } from '../middleware/tenant.js';

export const dashboardRouter = Router({ mergeParams: true });

dashboardRouter.get(
  '/',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId, role } = req.tenant!;
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const restRes = await client.query<{
        id: string;
        name: string;
        cafe_type: string;
        currency_code: string;
        default_country_code: string;
        timezone: string;
        analytics_scope: string;
        subscription_tier: string;
        messaging_cooldown_hours: number;
      }>(
        `
        SELECT
          id,
          name,
          cafe_type,
          currency_code,
          default_country_code,
          timezone,
          analytics_scope,
          subscription_tier,
          messaging_cooldown_hours
        FROM public.restaurants
        WHERE id = $1
        LIMIT 1
        `,
        [restaurantId],
      );

      const customerCountsRes = await client.query<{
        total: string;
        opted_in: string;
        pending: string;
        opted_out: string;
      }>(
        `
        SELECT
          count(*)::text AS total,
          count(*) FILTER (WHERE consent_status = 'opted_in')::text AS opted_in,
          count(*) FILTER (WHERE consent_status = 'pending')::text AS pending,
          count(*) FILTER (WHERE consent_status = 'opted_out')::text AS opted_out
        FROM public.customers
        WHERE restaurant_id = $1
        `,
        [restaurantId],
      );

      const orderCountsRes = await client.query<{ total_orders: string; total_revenue: string }>(
        `
        SELECT
          count(*)::text AS total_orders,
          coalesce(sum(order_amount), 0)::text AS total_revenue
        FROM public.orders
        WHERE restaurant_id = $1
        `,
        [restaurantId],
      );

      const campaignCountsRes = await client.query<{ total_campaigns: string }>(
        `
        SELECT count(*)::text AS total_campaigns
        FROM public.campaigns
        WHERE restaurant_id = $1
        `,
        [restaurantId],
      );

      const automationCountsRes = await client.query<{ active_automations: string }>(
        `
        SELECT count(*)::text AS active_automations
        FROM public.automation_rules
        WHERE restaurant_id = $1 AND is_active = true
        `,
        [restaurantId],
      );

      const whatsappRes = await client.query<{
        connection_status: string;
        provider_mode: string;
        display_phone_number: string | null;
      }>(
        `
        SELECT connection_status, provider_mode, display_phone_number
        FROM public.whatsapp_accounts
        WHERE restaurant_id = $1
        LIMIT 1
        `,
        [restaurantId],
      );

      const segmentsRes = await client.query<{
        id: string;
        key: string;
        name: string;
        description: string | null;
        suggested_strategy: string | null;
        customer_count: number;
      }>(
        `
        SELECT id, key, name, description, suggested_strategy, customer_count
        FROM public.customer_segments
        WHERE restaurant_id = $1
        ORDER BY is_system DESC, created_at ASC
        `,
        [restaurantId],
      );

      const recentImportsRes = await client.query<{
        id: string;
        file_name: string;
        dataset_type: string;
        status: string;
        total_rows: number;
        imported_customers_count: number;
        imported_orders_count: number;
        created_at: string;
      }>(
        `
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
        `,
        [restaurantId],
      );

      const topItemsRes = await client.query<{ item_name: string; total_qty: string; order_mentions: string }>(
        `
        SELECT
          oi.item_name,
          coalesce(sum(oi.quantity), 0)::text AS total_qty,
          count(DISTINCT oi.order_id)::text AS order_mentions
        FROM public.order_items oi
        WHERE oi.restaurant_id = $1
        GROUP BY oi.item_name
        ORDER BY sum(oi.quantity) DESC
        LIMIT 5
        `,
        [restaurantId],
      );

      const rest = restRes.rows[0]!;
      const cCounts = customerCountsRes.rows[0]!;
      const oCounts = orderCountsRes.rows[0]!;
      const wa = whatsappRes.rows[0];

      const totalCustomers = Number(cCounts.total);
      const totalOrders = Number(oCounts.total_orders);
      const totalRevenue = Number(oCounts.total_revenue);
      const totalCampaigns = Number(campaignCountsRes.rows[0]?.total_campaigns ?? '0');
      const activeAutomations = Number(automationCountsRes.rows[0]?.active_automations ?? '0');

      return {
        restaurant: {
          id: rest.id,
          name: rest.name,
          cafeType: rest.cafe_type,
          currencyCode: rest.currency_code.trim(),
          defaultCountryCode: rest.default_country_code,
          timezone: rest.timezone,
          analyticsScope: rest.analytics_scope,
          subscriptionTier: rest.subscription_tier,
          messagingCooldownHours: rest.messaging_cooldown_hours,
          role,
        },
        counts: {
          totalCustomers,
          optedInCustomers: Number(cCounts.opted_in),
          pendingConsentCustomers: Number(cCounts.pending),
          optedOutCustomers: Number(cCounts.opted_out),
          totalOrders,
          totalRevenue: totalOrders > 0 ? Math.round(totalRevenue * 100) / 100 : null,
          averageOrderValue:
            totalOrders > 0 ? Math.round((totalRevenue / totalOrders) * 100) / 100 : null,
          totalCampaigns,
          activeAutomations,
        },
        topItems: topItemsRes.rows.map((item) => ({
          itemName: item.item_name,
          totalQuantity: Number(item.total_qty),
          orderMentions: Number(item.order_mentions),
        })),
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
        segments: segmentsRes.rows.map((s) => ({
          id: s.id,
          key: s.key,
          name: s.name,
          description: s.description,
          suggestedStrategy: s.suggested_strategy,
          customerCount: s.customer_count,
        })),
        recentImports: recentImportsRes.rows.map((b) => ({
          id: b.id,
          fileName: b.file_name,
          datasetType: b.dataset_type,
          status: b.status,
          totalRows: b.total_rows,
          importedCustomersCount: b.imported_customers_count,
          importedOrdersCount: b.imported_orders_count,
          createdAt: b.created_at,
        })),
      };
    });

    res.json(payload);
  }),
);
