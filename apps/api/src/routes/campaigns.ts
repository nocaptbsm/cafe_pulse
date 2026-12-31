import { createCampaignSchema, estimateAudienceSchema } from '@cafepulse/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsContext, withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRestaurantMember } from '../middleware/tenant.js';
import {
  dispatchCampaignMessages,
  estimateCampaignAudience,
  processQueuedMessageLog,
} from '../services/messageDispatcher.js';
import { enqueueCampaignDispatch } from '../services/queue.js';

export const campaignsRouter = Router({ mergeParams: true });

const campaignIdSchema = z.string().uuid();

campaignsRouter.post(
  '/estimate-audience',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = estimateAudienceSchema.parse(req.body);

    const estimate = await withRlsContext(userId, async (client) => {
      return estimateCampaignAudience(client, restaurantId, input.segmentId ?? null);
    });

    res.json({ estimate });
  }),
);

campaignsRouter.get(
  '/',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    const campaigns = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        status: string;
        scheduled_at: string | null;
        started_at: string | null;
        completed_at: string | null;
        audience_total_count: number;
        audience_eligible_count: number;
        segment_name: string | null;
        template_name: string | null;
        coupon_code: string | null;
        queued_count: string;
        sent_count: string;
        delivered_count: string;
        read_count: string;
        failed_count: string;
        skipped_count: string;
        redemption_count: string;
        created_at: string;
      }>(
        `
        SELECT
          c.id,
          c.name,
          c.status,
          c.scheduled_at,
          c.started_at,
          c.completed_at,
          c.audience_total_count,
          c.audience_eligible_count,
          seg.name AS segment_name,
          tpl.name AS template_name,
          cp.code AS coupon_code,
          coalesce(ml_stats.queued_count, 0)::text AS queued_count,
          coalesce(ml_stats.sent_count, 0)::text AS sent_count,
          coalesce(ml_stats.delivered_count, 0)::text AS delivered_count,
          coalesce(ml_stats.read_count, 0)::text AS read_count,
          coalesce(ml_stats.failed_count, 0)::text AS failed_count,
          coalesce(ml_stats.skipped_count, 0)::text AS skipped_count,
          coalesce(cp_stats.redemption_count, 0)::text AS redemption_count,
          c.created_at
        FROM public.campaigns c
        LEFT JOIN public.customer_segments seg ON seg.id = c.segment_id
        LEFT JOIN public.message_templates tpl ON tpl.id = c.template_id
        LEFT JOIN LATERAL (
          SELECT id, code
          FROM public.coupons
          WHERE campaign_id = c.id
          ORDER BY created_at ASC
          LIMIT 1
        ) cp ON true
        LEFT JOIN LATERAL (
          SELECT
            count(*) FILTER (WHERE status = 'queued') AS queued_count,
            count(*) FILTER (WHERE status IN ('sent', 'delivered', 'read')) AS sent_count,
            count(*) FILTER (WHERE status IN ('delivered', 'read')) AS delivered_count,
            count(*) FILTER (WHERE status = 'read') AS read_count,
            count(*) FILTER (WHERE status = 'failed') AS failed_count,
            count(*) FILTER (WHERE status IN ('skipped_opt_out', 'skipped_cooldown')) AS skipped_count
          FROM public.message_logs ml
          WHERE ml.campaign_id = c.id
        ) ml_stats ON true
        LEFT JOIN LATERAL (
          SELECT count(*) AS redemption_count
          FROM public.coupon_redemptions cr
          WHERE cr.coupon_id = cp.id
        ) cp_stats ON true
        WHERE c.restaurant_id = $1
        ORDER BY c.created_at DESC
        `,
        [restaurantId],
      );
      return result.rows;
    });

    res.json({
      campaigns: campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        scheduledAt: c.scheduled_at,
        startedAt: c.started_at,
        completedAt: c.completed_at,
        audienceTotalCount: c.audience_total_count,
        audienceEligibleCount: c.audience_eligible_count,
        segmentName: c.segment_name ?? 'All Customers',
        templateName: c.template_name,
        couponCode: c.coupon_code,
        stats: {
          queued: Number(c.queued_count),
          sent: Number(c.sent_count),
          delivered: Number(c.delivered_count),
          read: Number(c.read_count),
          failed: Number(c.failed_count),
          skipped: Number(c.skipped_count),
          redemptions: Number(c.redemption_count),
        },
        createdAt: c.created_at,
      })),
    });
  }),
);

campaignsRouter.post(
  '/',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = createCampaignSchema.parse(req.body);

    if (input.launchMode === 'schedule' && !input.scheduledAt) {
      throw new AppError(400, 'SCHEDULED_AT_REQUIRED', 'scheduledAt timestamp is required when scheduling');
    }

    const created = await withRlsContext(userId, async (client) => {
      const tplRes = await client.query<{ id: string }>(
        'SELECT id FROM public.message_templates WHERE id = $1 AND restaurant_id = $2 LIMIT 1',
        [input.templateId, restaurantId],
      );
      if (tplRes.rows.length === 0) {
        throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Selected template was not found');
      }

      if (input.segmentId) {
        const segRes = await client.query<{ id: string }>(
          'SELECT id FROM public.customer_segments WHERE id = $1 AND restaurant_id = $2 LIMIT 1',
          [input.segmentId, restaurantId],
        );
        if (segRes.rows.length === 0) {
          throw new AppError(404, 'SEGMENT_NOT_FOUND', 'Selected segment was not found');
        }
      }

      const estimate = await estimateCampaignAudience(client, restaurantId, input.segmentId ?? null);

      const initialStatus =
        input.launchMode === 'draft'
          ? 'draft'
          : input.launchMode === 'schedule'
            ? 'scheduled'
            : 'queued';

      const campRes = await client.query<{
        id: string;
        name: string;
        status: string;
        scheduled_at: string | null;
      }>(
        `
        INSERT INTO public.campaigns (
          restaurant_id,
          name,
          segment_id,
          template_id,
          status,
          scheduled_at,
          variable_mapping,
          audience_total_count,
          audience_eligible_count,
          created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb, $8, $9, $10)
        RETURNING id, name, status, scheduled_at
        `,
        [
          restaurantId,
          input.name,
          input.segmentId ?? null,
          input.templateId,
          initialStatus,
          input.scheduledAt ?? null,
          JSON.stringify(input.variableMapping),
          estimate.totalInSegment,
          estimate.eligibleAfterCooldownCount,
          userId,
        ],
      );
      const campaign = campRes.rows[0]!;

      let createdCoupon: { id: string; code: string } | null = null;
      if (input.coupon) {
        const cpRes = await client.query<{ id: string; code: string }>(
          `
          INSERT INTO public.coupons (
            restaurant_id,
            campaign_id,
            code,
            discount_type,
            discount_value,
            description,
            min_order_amount,
            valid_until,
            max_redemptions,
            is_single_use_per_customer
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10)
          RETURNING id, code
          `,
          [
            restaurantId,
            campaign.id,
            input.coupon.code,
            input.coupon.discountType,
            input.coupon.discountValue,
            input.coupon.description ?? null,
            input.coupon.minOrderAmount ?? null,
            input.coupon.validUntil ?? null,
            input.coupon.maxRedemptions ?? null,
            input.coupon.isSingleUsePerCustomer,
          ],
        );
        createdCoupon = cpRes.rows[0]!;
      }

      return { campaign, createdCoupon, estimate };
    });

    if (input.launchMode === 'now') {
      const enqueued = await enqueueCampaignDispatch(created.campaign.id);
      if (!enqueued) {
        // Fallback immediate execution when running without background queue worker (e.g. integration tests)
        const dispatchRes = await withSystemContext(async (client) => {
          return dispatchCampaignMessages(client, created.campaign.id);
        });
        for (const msgLogId of dispatchRes.queuedMessageLogIds) {
          await withSystemContext(async (client) => {
            return processQueuedMessageLog(client, msgLogId);
          });
        }
      }
    } else if (input.launchMode === 'schedule' && input.scheduledAt) {
      await enqueueCampaignDispatch(created.campaign.id, new Date(input.scheduledAt));
    }

    res.status(201).json({
      campaign: created.campaign,
      coupon: created.createdCoupon,
      estimate: created.estimate,
    });
  }),
);

campaignsRouter.get(
  '/:campaignId',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = campaignIdSchema.safeParse(req.params.campaignId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CAMPAIGN_ID', 'Invalid campaignId UUID');
    }

    const detail = await withRlsContext(userId, async (client) => {
      const campRes = await client.query<{
        id: string;
        name: string;
        status: string;
        scheduled_at: string | null;
        started_at: string | null;
        completed_at: string | null;
        audience_total_count: number;
        audience_eligible_count: number;
      }>(
        `
        SELECT
          id,
          name,
          status,
          scheduled_at,
          started_at,
          completed_at,
          audience_total_count,
          audience_eligible_count
        FROM public.campaigns
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [parsedId.data, restaurantId],
      );
      const campaign = campRes.rows[0];
      if (!campaign) {
        throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
      }

      const logsRes = await client.query<{
        id: string;
        customer_id: string;
        customer_name: string | null;
        phone_e164: string;
        status: string;
        provider_message_id: string | null;
        error_message: string | null;
        sent_at: string | null;
        delivered_at: string | null;
        read_at: string | null;
      }>(
        `
        SELECT
          ml.id,
          ml.customer_id,
          c.full_name AS customer_name,
          ml.phone_e164,
          ml.status,
          ml.provider_message_id,
          ml.error_message,
          ml.sent_at,
          ml.delivered_at,
          ml.read_at
        FROM public.message_logs ml
        LEFT JOIN public.customers c ON c.id = ml.customer_id
        WHERE ml.campaign_id = $1 AND ml.restaurant_id = $2
        ORDER BY ml.created_at DESC
        LIMIT 200
        `,
        [parsedId.data, restaurantId],
      );

      return { campaign, logs: logsRes.rows };
    });

    res.json({
      campaign: {
        id: detail.campaign.id,
        name: detail.campaign.name,
        status: detail.campaign.status,
        scheduledAt: detail.campaign.scheduled_at,
        startedAt: detail.campaign.started_at,
        completedAt: detail.campaign.completed_at,
        audienceTotalCount: detail.campaign.audience_total_count,
        audienceEligibleCount: detail.campaign.audience_eligible_count,
      },
      messageLogs: detail.logs.map((l) => ({
        id: l.id,
        customerId: l.customer_id,
        customerName: l.customer_name,
        phoneE164: l.phone_e164,
        status: l.status,
        providerMessageId: l.provider_message_id,
        errorMessage: l.error_message,
        sentAt: l.sent_at,
        deliveredAt: l.delivered_at,
        readAt: l.read_at,
      })),
    });
  }),
);

campaignsRouter.post(
  '/:campaignId/cancel',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = campaignIdSchema.safeParse(req.params.campaignId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_CAMPAIGN_ID', 'Invalid campaignId UUID');
    }

    await withRlsContext(userId, async (client) => {
      const updated = await client.query<{ id: string }>(
        `
        UPDATE public.campaigns
        SET status = 'cancelled'
        WHERE id = $1 AND restaurant_id = $2 AND status IN ('draft', 'scheduled', 'queued')
        RETURNING id
        `,
        [parsedId.data, restaurantId],
      );
      if (updated.rows.length === 0) {
        throw new AppError(400, 'CANNOT_CANCEL', 'Only draft, scheduled, or queued campaigns can be cancelled');
      }
    });

    res.json({ status: 'cancelled' });
  }),
);
