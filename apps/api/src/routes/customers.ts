import {
  customerListQuerySchema,
  dpdpEraseQuerySchema,
  recordConsentSchema,
  type RestaurantRole,
} from '@cafepulse/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import {
  assertTenantRole,
  parseTenantRestaurantId,
  requireRestaurantMember,
} from '../middleware/tenant.js';
import { recomputeRestaurantIntelligence } from '../services/intelligenceEngine.js';

export const customersRouter = Router({ mergeParams: true });

const customerIdSchema = z.string().uuid();

customersRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;
    const query = customerListQuerySchema.parse(req.query);

    const offset = (query.page - 1) * query.pageSize;

    const payload = await withRlsContext(userId, async (client) => {
      const params: unknown[] = [restaurantId, userId];
      const conditions: string[] = ['c.restaurant_id = $1'];

      if (query.search) {
        params.push(`%${query.search}%`);
        const idx = params.length;
        conditions.push(
          `(coalesce(c.full_name, '') ILIKE $${idx} OR c.phone_e164 ILIKE $${idx} OR coalesce(c.email, '') ILIKE $${idx})`,
        );
      }

      if (query.consentStatus) {
        params.push(query.consentStatus);
        conditions.push(`c.consent_status = $${params.length}`);
      }

      if (query.analyticsScope) {
        params.push(query.analyticsScope);
        conditions.push(`c.analytics_scope = $${params.length}`);
      }

      const needsMetricsJoinForCount = Boolean(query.segmentKey);
      if (query.segmentKey) {
        params.push(query.segmentKey);
        conditions.push(`cm.segment_key = $${params.length}`);
      }

      const whereClause = conditions.join(' AND ');
      const countJoin = needsMetricsJoinForCount
        ? 'LEFT JOIN public.customer_metrics cm ON cm.customer_id = c.id'
        : '';

      const listParams = [...params, query.pageSize, offset];
      const limitIdx = listParams.length - 1;
      const offsetIdx = listParams.length;

      const combinedRes = await client.query<{
        member_role: RestaurantRole | null;
        total: number;
        rows: Array<{
          id: string;
          full_name: string | null;
          phone_e164: string;
          email: string | null;
          birthday: string | null;
          analytics_scope: 'basic_only' | 'transactions';
          consent_status: 'opted_in' | 'pending' | 'opted_out';
          created_at: string;
          total_spent: string | null;
          order_count: number | null;
          aov: string | null;
          last_order_at: string | null;
          recency_days: number | null;
          rfm_score: string | null;
          segment_key: string | null;
        }>;
      }>(
        `
        WITH membership AS (
          SELECT role
          FROM public.restaurant_members
          WHERE restaurant_id = $1 AND user_id = $2
          LIMIT 1
        ),
        tot AS (
          SELECT count(*)::int AS total
          FROM public.customers c
          ${countJoin}
          WHERE ${whereClause}
        ),
        paged AS (
          SELECT
            row_number() OVER (ORDER BY cm.last_order_at DESC NULLS LAST, c.created_at DESC) AS rn,
            c.id,
            c.full_name,
            c.phone_e164,
            c.email,
            c.birthday::text AS birthday,
            c.analytics_scope,
            c.consent_status,
            c.created_at,
            cm.total_spent::text AS total_spent,
            cm.order_count,
            cm.aov::text AS aov,
            cm.last_order_at,
            cm.recency_days,
            cm.rfm_score,
            cm.segment_key
          FROM public.customers c
          LEFT JOIN public.customer_metrics cm ON cm.customer_id = c.id
          WHERE ${whereClause}
          ORDER BY cm.last_order_at DESC NULLS LAST, c.created_at DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}
        )
        SELECT
          (SELECT role FROM membership) AS member_role,
          (SELECT total FROM tot) AS total,
          coalesce((SELECT json_agg(p ORDER BY p.rn) FROM paged p), '[]'::json) AS rows
        `,
        listParams,
      );

      const resRow = combinedRes.rows[0];
      assertTenantRole(resRow?.member_role);

      const total = resRow?.total ?? 0;

      return {
        total,
        page: query.page,
        pageSize: query.pageSize,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
        customers: (resRow?.rows ?? []).map((row) => ({
          id: row.id,
          fullName: row.full_name,
          phoneE164: row.phone_e164,
          email: row.email,
          birthday: row.birthday,
          analyticsScope: row.analytics_scope,
          consentStatus: row.consent_status,
          createdAt: row.created_at,
          metrics:
            row.analytics_scope === 'transactions' && row.order_count !== null
              ? {
                  totalSpent: Number(row.total_spent ?? 0),
                  orderCount: row.order_count,
                  aov: Number(row.aov ?? 0),
                  lastOrderAt: row.last_order_at,
                  recencyDays: row.recency_days,
                  rfmScore: row.rfm_score,
                  segmentKey: row.segment_key,
                }
              : null,
        })),
      };
    });

    res.json(payload);
  }),
);

customersRouter.post(
  '/recompute-intelligence',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    const summary = await withRlsContext(userId, async (client) => {
      return recomputeRestaurantIntelligence(client, restaurantId);
    });

    res.json({ summary });
  }),
);

customersRouter.get(
  '/:customerId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;
    const parsedId = customerIdSchema.safeParse(req.params.customerId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CUSTOMER_ID', 'Invalid customerId UUID');
    }

    const detail = await withRlsContext(userId, async (client) => {
      const combined = await client.query<{
        member_role: RestaurantRole | null;
        customer_row: {
          id: string;
          external_customer_id: string | null;
          full_name: string | null;
          phone_e164: string;
          email: string | null;
          birthday: string | null;
          analytics_scope: 'basic_only' | 'transactions';
          consent_status: 'opted_in' | 'pending' | 'opted_out';
          last_marketing_sent_at: string | null;
          created_at: string;
          total_spent: string | null;
          order_count: number | null;
          aov: string | null;
          first_order_at: string | null;
          last_order_at: string | null;
          recency_days: number | null;
          rfm_r: number | null;
          rfm_f: number | null;
          rfm_m: number | null;
          rfm_score: string | null;
          segment_key: string | null;
        } | null;
        orders: Array<{
          id: string;
          externalOrderId: string | null;
          orderDate: string;
          orderAmount: number;
          currencyCode: string;
          couponCodeUsed: string | null;
          items: Array<{ itemName: string; quantity: number }>;
        }>;
        consents: Array<{
          id: string;
          status: string;
          source: string;
          purpose: string;
          evidenceNote: string | null;
          recordedAt: string;
          withdrawnAt: string | null;
        }>;
      }>(
        `
        WITH membership AS (
          SELECT role
          FROM public.restaurant_members
          WHERE restaurant_id = $2 AND user_id = $3
          LIMIT 1
        ),
        cust AS (
          SELECT
            c.id,
            c.external_customer_id,
            c.full_name,
            c.phone_e164,
            c.email,
            c.birthday::text AS birthday,
            c.analytics_scope,
            c.consent_status,
            c.last_marketing_sent_at,
            c.created_at,
            cm.total_spent::text AS total_spent,
            cm.order_count,
            cm.aov::text AS aov,
            cm.first_order_at,
            cm.last_order_at,
            cm.recency_days,
            cm.rfm_r,
            cm.rfm_f,
            cm.rfm_m,
            cm.rfm_score,
            cm.segment_key
          FROM public.customers c
          LEFT JOIN public.customer_metrics cm ON cm.customer_id = c.id
          WHERE c.id = $1 AND c.restaurant_id = $2
          LIMIT 1
        ),
        ord AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', sub.id,
                'externalOrderId', sub.external_order_id,
                'orderDate', sub.order_date,
                'orderAmount', sub.order_amount,
                'currencyCode', sub.currency_code,
                'couponCodeUsed', sub.coupon_code_used,
                'items', sub.items
              )
              ORDER BY sub.order_date DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT
              o.id,
              o.external_order_id,
              o.order_date,
              o.order_amount::float8 AS order_amount,
              trim(o.currency_code) AS currency_code,
              o.coupon_code_used,
              coalesce(
                json_agg(
                  json_build_object('itemName', oi.item_name, 'quantity', oi.quantity)
                ) FILTER (WHERE oi.id IS NOT NULL),
                '[]'::json
              ) AS items
            FROM public.orders o
            LEFT JOIN public.order_items oi ON oi.order_id = o.id
            WHERE o.customer_id = $1 AND o.restaurant_id = $2
            GROUP BY o.id
            ORDER BY o.order_date DESC
            LIMIT 50
          ) sub
        ),
        cons AS (
          SELECT coalesce(
            json_agg(
              json_build_object(
                'id', sub.id,
                'status', sub.status,
                'source', sub.source,
                'purpose', sub.purpose,
                'evidenceNote', sub.evidence_note,
                'recordedAt', sub.recorded_at,
                'withdrawnAt', sub.withdrawn_at
              )
              ORDER BY sub.recorded_at DESC
            ),
            '[]'::json
          ) AS items
          FROM (
            SELECT id, status, source, purpose, evidence_note, recorded_at, withdrawn_at
            FROM public.customer_consents
            WHERE customer_id = $1 AND restaurant_id = $2
            ORDER BY recorded_at DESC
            LIMIT 25
          ) sub
        )
        SELECT
          (SELECT role FROM membership) AS member_role,
          (SELECT row_to_json(cust) FROM cust) AS customer_row,
          (SELECT items FROM ord) AS orders,
          (SELECT items FROM cons) AS consents
        `,
        [parsedId.data, restaurantId, userId],
      );

      const resRow = combined.rows[0];
      assertTenantRole(resRow?.member_role);

      const c = resRow?.customer_row;
      if (!c) {
        throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer record not found');
      }

      return {
        customer: {
          id: c.id,
          externalCustomerId: c.external_customer_id,
          fullName: c.full_name,
          phoneE164: c.phone_e164,
          email: c.email,
          birthday: c.birthday,
          analyticsScope: c.analytics_scope,
          consentStatus: c.consent_status,
          lastMarketingSentAt: c.last_marketing_sent_at,
          createdAt: c.created_at,
          metrics:
            c.analytics_scope === 'transactions' && c.order_count !== null
              ? {
                  totalSpent: Number(c.total_spent ?? 0),
                  orderCount: c.order_count,
                  aov: Number(c.aov ?? 0),
                  firstOrderAt: c.first_order_at,
                  lastOrderAt: c.last_order_at,
                  recencyDays: c.recency_days,
                  rfmR: c.rfm_r,
                  rfmF: c.rfm_f,
                  rfmM: c.rfm_m,
                  rfmScore: c.rfm_score,
                  segmentKey: c.segment_key,
                }
              : null,
        },
        orders: resRow!.orders,
        consentHistory: resRow!.consents,
      };
    });

    res.json(detail);
  }),
);

customersRouter.post(
  '/:customerId/consent',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = customerIdSchema.safeParse(req.params.customerId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CUSTOMER_ID', 'Invalid customerId UUID');
    }

    const input = recordConsentSchema.parse(req.body);

    const updated = await withRlsContext(userId, async (client) => {
      const custRes = await client.query<{ id: string }>(
        `
        UPDATE public.customers
        SET consent_status = $3
        WHERE id = $1 AND restaurant_id = $2
        RETURNING id
        `,
        [parsedId.data, restaurantId, input.status],
      );
      if (custRes.rows.length === 0) {
        throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer record not found');
      }

      const consentRes = await client.query<{
        id: string;
        status: string;
        source: string;
        purpose: string;
        recorded_at: string;
      }>(
        `
        INSERT INTO public.customer_consents (
          restaurant_id,
          customer_id,
          status,
          source,
          purpose,
          evidence_note,
          recorded_by,
          withdrawn_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, status, source, purpose, recorded_at
        `,
        [
          restaurantId,
          parsedId.data,
          input.status,
          input.source,
          input.purpose,
          input.evidenceNote ?? null,
          userId,
          input.status === 'opted_out' ? new Date().toISOString() : null,
        ],
      );

      return consentRes.rows[0]!;
    });

    res.status(201).json({ consent: updated });
  }),
);

customersRouter.get(
  '/:customerId/export',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = customerIdSchema.safeParse(req.params.customerId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CUSTOMER_ID', 'Invalid customerId UUID');
    }

    const bundle = await withRlsContext(userId, async (client) => {
      const custRes = await client.query<{
        id: string;
        external_customer_id: string | null;
        full_name: string | null;
        phone_e164: string;
        email: string | null;
        birthday: string | null;
        analytics_scope: string;
        consent_status: string;
        created_at: string;
      }>(
        `
        SELECT
          id,
          external_customer_id,
          full_name,
          phone_e164,
          email,
          birthday::text AS birthday,
          analytics_scope,
          consent_status,
          created_at
        FROM public.customers
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [parsedId.data, restaurantId],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer record not found');
      }

      const consents = await client.query(
        `
        SELECT id, status, source, purpose, evidence_note, recorded_at, withdrawn_at
        FROM public.customer_consents
        WHERE customer_id = $1 AND restaurant_id = $2
        ORDER BY recorded_at DESC
        `,
        [parsedId.data, restaurantId],
      );
      const orders = await client.query(
        `
        SELECT o.id, o.external_order_id, o.order_date, o.order_amount, o.currency_code, o.coupon_code_used
        FROM public.orders o
        WHERE o.customer_id = $1 AND o.restaurant_id = $2
        ORDER BY o.order_date DESC
        `,
        [parsedId.data, restaurantId],
      );
      const messages = await client.query(
        `
        SELECT id, campaign_id, automation_execution_id, status, sent_at, delivered_at, read_at, created_at
        FROM public.message_logs
        WHERE customer_id = $1 AND restaurant_id = $2
        ORDER BY created_at DESC
        `,
        [parsedId.data, restaurantId],
      );
      const redemptions = await client.query(
        `
        SELECT cr.id, cp.code, cr.redemption_source, cr.order_amount, cr.redeemed_at
        FROM public.coupon_redemptions cr
        JOIN public.coupons cp ON cp.id = cr.coupon_id
        WHERE cr.customer_id = $1 AND cr.restaurant_id = $2
        ORDER BY cr.redeemed_at DESC
        `,
        [parsedId.data, restaurantId],
      );

      return {
        exportedAt: new Date().toISOString(),
        framework: 'DPDP_PORTABLE_EXPORT',
        customer,
        consentHistory: consents.rows,
        orders: orders.rows,
        messageLogs: messages.rows,
        couponRedemptions: redemptions.rows,
      };
    });

    res.json(bundle);
  }),
);

customersRouter.delete(
  '/:customerId',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = customerIdSchema.safeParse(req.params.customerId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CUSTOMER_ID', 'Invalid customerId UUID');
    }

    const { mode } = dpdpEraseQuerySchema.parse(req.query);

    const result = await withRlsContext(userId, async (client) => {
      const custRes = await client.query<{ id: string; phone_e164: string }>(
        'SELECT id, phone_e164 FROM public.customers WHERE id = $1 AND restaurant_id = $2 FOR UPDATE',
        [parsedId.data, restaurantId],
      );
      const cust = custRes.rows[0];
      if (!cust) {
        throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer record not found');
      }

      // Scrub any raw/normalized PII staged in import_rows for this customer
      await client.query(
        `
        UPDATE public.import_rows
        SET
          raw_data = jsonb_build_object('erased', true, 'erasedAt', now()::text),
          normalized_data = NULL
        WHERE restaurant_id = $1
          AND (customer_id = $2 OR normalized_data->>'phoneE164' = $3)
        `,
        [restaurantId, cust.id, cust.phone_e164],
      );

      if (mode === 'anonymize') {
        const anonPhone = `erased:${cust.id}`;
        await client.query(
          `
          UPDATE public.customers
          SET
            full_name = 'Erased Guest',
            external_customer_id = NULL,
            phone_e164 = $3,
            raw_phone = NULL,
            email = NULL,
            birthday = NULL,
            consent_status = 'opted_out'
          WHERE id = $1 AND restaurant_id = $2
          `,
          [cust.id, restaurantId, anonPhone],
        );

        await client.query(
          `
          UPDATE public.message_logs
          SET phone_e164 = $3
          WHERE customer_id = $1 AND restaurant_id = $2
          `,
          [cust.id, restaurantId, anonPhone],
        );

        await client.query(
          `
          INSERT INTO public.customer_consents (
            restaurant_id, customer_id, status, source, purpose, evidence_note, recorded_by, withdrawn_at
          )
          VALUES ($1, $2, 'opted_out', 'DPDP Erasure (Anonymized)', 'all_processing', 'PII anonymized on request', $3, now())
          `,
          [restaurantId, cust.id, userId],
        );

        await recomputeRestaurantIntelligence(client, restaurantId);
        return { mode: 'anonymize', customerId: cust.id };
      }

      await client.query(
        'DELETE FROM public.customers WHERE id = $1 AND restaurant_id = $2',
        [cust.id, restaurantId],
      );

      await recomputeRestaurantIntelligence(client, restaurantId);
      return { mode: 'delete', customerId: cust.id };
    });

    res.json(result);
  }),
);
