import { createAutomationRuleSchema, updateAutomationRuleSchema } from '@cafepulse/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsContext, withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRestaurantMember } from '../middleware/tenant.js';
import { evaluateAutomationsForRestaurant } from '../services/automationEngine.js';
import { processQueuedMessageLog } from '../services/messageDispatcher.js';
import { enqueueMessageSend } from '../services/queue.js';

export const automationsRouter = Router({ mergeParams: true });

const ruleIdSchema = z.string().uuid();

automationsRouter.get(
  '/',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    const data = await withRlsContext(userId, async (client) => {
      const rulesRes = await client.query<{
        id: string;
        name: string;
        trigger_type: string;
        is_active: boolean;
        config: unknown;
        template_id: string | null;
        template_name: string | null;
        coupon_id: string | null;
        coupon_code: string | null;
        sent_count: string;
        skipped_cooldown_count: string;
        skipped_consent_count: string;
        failed_count: string;
        created_at: string;
      }>(
        `
        SELECT
          ar.id,
          ar.name,
          ar.trigger_type,
          ar.is_active,
          ar.config,
          ar.template_id,
          tpl.name AS template_name,
          ar.coupon_id,
          cp.code AS coupon_code,
          count(ae.id) FILTER (WHERE ae.status = 'sent')::text AS sent_count,
          count(ae.id) FILTER (WHERE ae.status = 'skipped_cooldown')::text AS skipped_cooldown_count,
          count(ae.id) FILTER (WHERE ae.status = 'skipped_consent')::text AS skipped_consent_count,
          count(ae.id) FILTER (WHERE ae.status = 'failed')::text AS failed_count,
          ar.created_at
        FROM public.automation_rules ar
        LEFT JOIN public.message_templates tpl ON tpl.id = ar.template_id
        LEFT JOIN public.coupons cp ON cp.id = ar.coupon_id
        LEFT JOIN public.automation_executions ae ON ae.automation_rule_id = ar.id
        WHERE ar.restaurant_id = $1
        GROUP BY ar.id, tpl.name, cp.code
        ORDER BY ar.created_at DESC
        `,
        [restaurantId],
      );

      const recentExecsRes = await client.query<{
        id: string;
        rule_name: string;
        trigger_type: string;
        customer_name: string | null;
        phone_e164: string;
        status: string;
        reason: string | null;
        executed_at: string;
      }>(
        `
        SELECT
          ae.id,
          ar.name AS rule_name,
          ar.trigger_type,
          c.full_name AS customer_name,
          c.phone_e164,
          ae.status,
          ae.reason,
          ae.executed_at
        FROM public.automation_executions ae
        JOIN public.automation_rules ar ON ar.id = ae.automation_rule_id
        JOIN public.customers c ON c.id = ae.customer_id
        WHERE ae.restaurant_id = $1
        ORDER BY ae.executed_at DESC
        LIMIT 30
        `,
        [restaurantId],
      );

      return { rules: rulesRes.rows, executions: recentExecsRes.rows };
    });

    res.json({
      rules: data.rules.map((r) => ({
        id: r.id,
        name: r.name,
        triggerType: r.trigger_type,
        isActive: r.is_active,
        config: r.config,
        templateId: r.template_id,
        templateName: r.template_name,
        couponId: r.coupon_id,
        couponCode: r.coupon_code,
        stats: {
          sent: Number(r.sent_count),
          skippedCooldown: Number(r.skipped_cooldown_count),
          skippedConsent: Number(r.skipped_consent_count),
          failed: Number(r.failed_count),
        },
        createdAt: r.created_at,
      })),
      recentExecutions: data.executions.map((e) => ({
        id: e.id,
        ruleName: e.rule_name,
        triggerType: e.trigger_type,
        customerName: e.customer_name,
        phoneE164: e.phone_e164,
        status: e.status,
        reason: e.reason,
        executedAt: e.executed_at,
      })),
    });
  }),
);

automationsRouter.post(
  '/',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = createAutomationRuleSchema.parse(req.body);

    const created = await withRlsContext(userId, async (client) => {
      const tplRes = await client.query<{ id: string }>(
        'SELECT id FROM public.message_templates WHERE id = $1 AND restaurant_id = $2 LIMIT 1',
        [input.templateId, restaurantId],
      );
      if (tplRes.rows.length === 0) {
        throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Message template not found');
      }

      let couponId = input.couponId ?? null;
      if (input.coupon) {
        const cpRes = await client.query<{ id: string }>(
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
          RETURNING id
          `,
          [
            restaurantId,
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
        couponId = cpRes.rows[0]!.id;
      }

      const resRule = await client.query<{
        id: string;
        name: string;
        trigger_type: string;
        is_active: boolean;
        config: unknown;
        template_id: string;
        coupon_id: string | null;
        created_at: string;
      }>(
        `
        INSERT INTO public.automation_rules (
          restaurant_id,
          name,
          trigger_type,
          is_active,
          config,
          template_id,
          coupon_id,
          created_by
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
        RETURNING id, name, trigger_type, is_active, config, template_id, coupon_id, created_at
        `,
        [
          restaurantId,
          input.name,
          input.triggerType,
          input.isActive,
          JSON.stringify(input.config),
          input.templateId,
          couponId,
          userId,
        ],
      );
      return resRule.rows[0]!;
    });

    res.status(201).json({
      rule: {
        id: created.id,
        name: created.name,
        triggerType: created.trigger_type,
        isActive: created.is_active,
        config: created.config,
        templateId: created.template_id,
        couponId: created.coupon_id,
        createdAt: created.created_at,
      },
    });
  }),
);

automationsRouter.patch(
  '/:ruleId',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = ruleIdSchema.safeParse(req.params.ruleId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_RULE_ID', 'Invalid ruleId UUID');
    }

    const input = updateAutomationRuleSchema.parse(req.body);

    const updated = await withRlsContext(userId, async (client) => {
      const existingRes = await client.query<{
        name: string;
        is_active: boolean;
        template_id: string | null;
        coupon_id: string | null;
        config: unknown;
      }>(
        `
        SELECT name, is_active, template_id, coupon_id, config
        FROM public.automation_rules
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [parsedId.data, restaurantId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'RULE_NOT_FOUND', 'Automation rule not found');
      }

      const nextRes = await client.query<{
        id: string;
        name: string;
        trigger_type: string;
        is_active: boolean;
        config: unknown;
      }>(
        `
        UPDATE public.automation_rules
        SET
          name = $3,
          is_active = $4,
          template_id = $5,
          coupon_id = $6,
          config = $7::jsonb
        WHERE id = $1 AND restaurant_id = $2
        RETURNING id, name, trigger_type, is_active, config
        `,
        [
          parsedId.data,
          restaurantId,
          input.name ?? existing.name,
          input.isActive ?? existing.is_active,
          input.templateId ?? existing.template_id,
          input.couponId !== undefined ? input.couponId : existing.coupon_id,
          JSON.stringify(input.config ?? existing.config),
        ],
      );
      return nextRes.rows[0]!;
    });

    res.json({ rule: updated });
  }),
);

automationsRouter.post(
  '/run',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const evalRes = await withSystemContext(async (client) => {
      return evaluateAutomationsForRestaurant(client, restaurantId);
    });

    const dispatchedResults: string[] = [];
    for (const messageLogId of evalRes.queuedMessageLogIds) {
      const enqueued = await enqueueMessageSend(messageLogId);
      if (!enqueued) {
        const sendOutcome = await withSystemContext((client) =>
          processQueuedMessageLog(client, messageLogId),
        );
        dispatchedResults.push(sendOutcome.status);
      } else {
        dispatchedResults.push('queued');
      }
    }

    res.json({
      rulesEvaluated: evalRes.rulesEvaluated,
      triggeredCount: evalRes.queuedMessageLogIds.length,
      skippedCooldownCount: evalRes.skippedCooldownCount,
      alreadyExecutedSkippedCount: evalRes.alreadyExecutedSkippedCount,
      dispatchedResults,
    });
  }),
);
