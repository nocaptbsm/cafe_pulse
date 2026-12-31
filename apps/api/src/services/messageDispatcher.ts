import type { TemplateVariableSource, WhatsAppProviderMode } from '@cafepulse/shared';
import type { PoolClient } from 'pg';
import {
  getMessagingProvider,
  resolveOrderedTemplateVariables,
} from './messagingProvider.js';

export const DEFAULT_SANDBOX_TEMPLATES = [
  {
    name: 'cafe_comeback_offer',
    language: 'en',
    category: 'MARKETING',
    status: 'approved',
    bodyText:
      'Hey {{1}}! We miss seeing you at {{2}}. Show code {{3}} on your next visit for a special offer.',
  },
  {
    name: 'cafe_birthday_treat',
    language: 'en',
    category: 'MARKETING',
    status: 'approved',
    bodyText:
      'Happy Birthday {{1}}! Celebrate at {{2}} this week with code {{3}} for a birthday treat on us.',
  },
  {
    name: 'cafe_welcome_greeting',
    language: 'en',
    category: 'MARKETING',
    status: 'approved',
    bodyText:
      'Welcome to {{2}}, {{1}}! Thanks for joining our community. Enjoy code {{3}} on your next cup.',
  },
] as const;

export async function seedDefaultSandboxTemplates(
  client: PoolClient,
  restaurantId: string,
): Promise<void> {
  for (const tpl of DEFAULT_SANDBOX_TEMPLATES) {
    await client.query(
      `
      INSERT INTO public.message_templates (
        restaurant_id,
        name,
        language,
        category,
        status,
        body_text,
        variables_schema
      )
      VALUES ($1, $2, $3, $4, $5, $6, '["1","2","3"]'::jsonb)
      ON CONFLICT (restaurant_id, name, language) DO NOTHING
      `,
      [restaurantId, tpl.name, tpl.language, tpl.category, tpl.status, tpl.bodyText],
    );
  }
}

export async function estimateCampaignAudience(
  client: PoolClient,
  restaurantId: string,
  segmentId: string | null | undefined,
) {
  const restRes = await client.query<{ messaging_cooldown_hours: number }>(
    'SELECT messaging_cooldown_hours FROM public.restaurants WHERE id = $1 LIMIT 1',
    [restaurantId],
  );
  const cooldownHours = restRes.rows[0]?.messaging_cooldown_hours ?? 72;

  const query = segmentId
    ? `
      SELECT
        count(c.id)::text AS total_in_segment,
        count(c.id) FILTER (WHERE c.consent_status = 'opted_in')::text AS opted_in_count,
        count(c.id) FILTER (
          WHERE c.consent_status = 'opted_in'
            AND (
              c.last_marketing_sent_at IS NULL
              OR c.last_marketing_sent_at <= now() - ($3 * interval '1 hour')
            )
        )::text AS eligible_after_cooldown
      FROM public.segment_members sm
      JOIN public.customers c ON c.id = sm.customer_id
      WHERE sm.restaurant_id = $1 AND sm.segment_id = $2
      `
    : `
      SELECT
        count(c.id)::text AS total_in_segment,
        count(c.id) FILTER (WHERE c.consent_status = 'opted_in')::text AS opted_in_count,
        count(c.id) FILTER (
          WHERE c.consent_status = 'opted_in'
            AND (
              c.last_marketing_sent_at IS NULL
              OR c.last_marketing_sent_at <= now() - ($2 * interval '1 hour')
            )
        )::text AS eligible_after_cooldown
      FROM public.customers c
      WHERE c.restaurant_id = $1
      `;

  const res = await client.query<{
    total_in_segment: string;
    opted_in_count: string;
    eligible_after_cooldown: string;
  }>(query, segmentId ? [restaurantId, segmentId, cooldownHours] : [restaurantId, cooldownHours]);

  const totalInSegment = Number(res.rows[0]?.total_in_segment ?? '0');
  const optedInCount = Number(res.rows[0]?.opted_in_count ?? '0');
  const eligibleAfterCooldownCount = Number(res.rows[0]?.eligible_after_cooldown ?? '0');

  return {
    totalInSegment,
    optedInCount,
    eligibleAfterCooldownCount,
    excludedOptOutOrPending: Math.max(0, totalInSegment - optedInCount),
    excludedCooldown: Math.max(0, optedInCount - eligibleAfterCooldownCount),
    cooldownHours,
  };
}

/**
 * Transitions a campaign into 'sending', materializes idempotent queued message_logs
 * for opted-in recipients, and returns the queued message_log IDs.
 */
export async function dispatchCampaignMessages(
  client: PoolClient,
  campaignId: string,
): Promise<{ restaurantId: string; queuedMessageLogIds: string[] }> {
  const campRes = await client.query<{
    id: string;
    restaurant_id: string;
    segment_id: string | null;
    template_id: string | null;
    status: string;
  }>(
    `
    SELECT id, restaurant_id, segment_id, template_id, status
    FROM public.campaigns
    WHERE id = $1
    FOR UPDATE
    `,
    [campaignId],
  );
  const campaign = campRes.rows[0];
  if (!campaign) {
    throw new Error(`Campaign ${campaignId} not found`);
  }

  if (campaign.status === 'cancelled' || campaign.status === 'completed') {
    return { restaurantId: campaign.restaurant_id, queuedMessageLogIds: [] };
  }

  const estimate = await estimateCampaignAudience(
    client,
    campaign.restaurant_id,
    campaign.segment_id,
  );

  const recipientsQuery = campaign.segment_id
    ? `
      SELECT c.id AS customer_id, c.phone_e164
      FROM public.segment_members sm
      JOIN public.customers c ON c.id = sm.customer_id
      WHERE sm.restaurant_id = $1
        AND sm.segment_id = $2
        AND c.consent_status = 'opted_in'
      `
    : `
      SELECT c.id AS customer_id, c.phone_e164
      FROM public.customers c
      WHERE c.restaurant_id = $1
        AND c.consent_status = 'opted_in'
      `;

  const recipientsRes = await client.query<{ customer_id: string; phone_e164: string }>(
    recipientsQuery,
    campaign.segment_id ? [campaign.restaurant_id, campaign.segment_id] : [campaign.restaurant_id],
  );

  const queuedIds: string[] = [];
  for (const r of recipientsRes.rows) {
    const idempotencyKey = `campaign:${campaign.id}:customer:${r.customer_id}`;
    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO public.message_logs (
        restaurant_id,
        campaign_id,
        customer_id,
        phone_e164,
        template_id,
        idempotency_key,
        status
      )
      VALUES ($1, $2, $3, $4, $5, $6, 'queued')
      ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING
      RETURNING id
      `,
      [
        campaign.restaurant_id,
        campaign.id,
        r.customer_id,
        r.phone_e164,
        campaign.template_id,
        idempotencyKey,
      ],
    );
    if (insertRes.rows[0]?.id) {
      queuedIds.push(insertRes.rows[0].id);
    }
  }

  const nextStatus = queuedIds.length === 0 ? 'completed' : 'sending';

  await client.query(
    `
    UPDATE public.campaigns
    SET
      status = $2,
      started_at = coalesce(started_at, now()),
      completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END,
      audience_total_count = $3,
      audience_eligible_count = $4
    WHERE id = $1
    `,
    [campaign.id, nextStatus, estimate.totalInSegment, estimate.eligibleAfterCooldownCount],
  );

  return {
    restaurantId: campaign.restaurant_id,
    queuedMessageLogIds: queuedIds,
  };
}

/**
 * Processes a single queued message_log with strict send-time consent and cooldown guards.
 */
export async function processQueuedMessageLog(
  client: PoolClient,
  messageLogId: string,
): Promise<{ status: string; providerMessageId?: string }> {
  const logRes = await client.query<{
    id: string;
    restaurant_id: string;
    campaign_id: string | null;
    automation_execution_id: string | null;
    customer_id: string;
    phone_e164: string;
    template_id: string | null;
    status: string;
    campaign_status: string | null;
    variable_mapping: Record<string, { source: TemplateVariableSource; staticValue?: string }> | null;
    consent_status: string;
    full_name: string | null;
    last_marketing_sent_at: Date | null;
    cafe_name: string;
    cooldown_hours: number;
    provider_mode: WhatsAppProviderMode | null;
    waba_id: string | null;
    phone_number_id: string | null;
    display_phone_number: string | null;
    encrypted_access_token: string | null;
    connection_status: string | null;
    template_name: string | null;
    template_language: string | null;
    template_status: string | null;
    body_text: string | null;
    coupon_code: string | null;
    coupon_description: string | null;
  }>(
    `
    SELECT
      ml.id,
      ml.restaurant_id,
      ml.campaign_id,
      ml.automation_execution_id,
      ml.customer_id,
      ml.phone_e164,
      ml.template_id,
      ml.status,
      camp.status AS campaign_status,
      coalesce(
        camp.variable_mapping,
        ar.config->'variableMapping',
        '{}'::jsonb
      ) AS variable_mapping,
      cust.consent_status,
      cust.full_name,
      cust.last_marketing_sent_at,
      rest.name AS cafe_name,
      rest.messaging_cooldown_hours AS cooldown_hours,
      wa.provider_mode,
      wa.waba_id,
      wa.phone_number_id,
      wa.display_phone_number,
      wa.encrypted_access_token,
      wa.connection_status,
      tpl.name AS template_name,
      tpl.language AS template_language,
      tpl.status AS template_status,
      tpl.body_text,
      coalesce(cp_camp.code, cp_auto.code) AS coupon_code,
      coalesce(cp_camp.description, cp_auto.description) AS coupon_description
    FROM public.message_logs ml
    JOIN public.customers cust ON cust.id = ml.customer_id
    JOIN public.restaurants rest ON rest.id = ml.restaurant_id
    LEFT JOIN public.campaigns camp ON camp.id = ml.campaign_id
    LEFT JOIN public.automation_executions ae ON ae.id = ml.automation_execution_id
    LEFT JOIN public.automation_rules ar ON ar.id = ae.automation_rule_id
    LEFT JOIN public.whatsapp_accounts wa ON wa.restaurant_id = ml.restaurant_id
    LEFT JOIN public.message_templates tpl ON tpl.id = ml.template_id
    LEFT JOIN LATERAL (
      SELECT code, description
      FROM public.coupons c
      WHERE c.campaign_id = ml.campaign_id
      ORDER BY c.created_at ASC
      LIMIT 1
    ) cp_camp ON ml.campaign_id IS NOT NULL
    LEFT JOIN public.coupons cp_auto ON cp_auto.id = ar.coupon_id
    WHERE ml.id = $1
    FOR UPDATE OF ml SKIP LOCKED
    `,
    [messageLogId],
  );

  const row = logRes.rows[0];
  if (!row || row.status !== 'queued') {
    return { status: row?.status ?? 'not_found' };
  }

  if (row.campaign_status === 'cancelled') {
    await client.query(
      `UPDATE public.message_logs SET status = 'failed', error_message = 'Campaign cancelled' WHERE id = $1`,
      [row.id],
    );
    return { status: 'failed' };
  }

  // Send-time guard 1: Consent verification (guest may have opted out after scheduling)
  if (row.consent_status !== 'opted_in') {
    await client.query(
      `
      UPDATE public.message_logs
      SET status = 'skipped_opt_out', error_message = 'Customer is not opted in at send time'
      WHERE id = $1
      `,
      [row.id],
    );
    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'skipped_consent', reason = 'Opted out at send time' WHERE id = $1`,
        [row.automation_execution_id],
      );
    }
    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }
    return { status: 'skipped_opt_out' };
  }

  // Send-time guard 2: Frequency cap cooldown
  if (row.last_marketing_sent_at) {
    const elapsedMs = Date.now() - new Date(row.last_marketing_sent_at).getTime();
    if (elapsedMs < row.cooldown_hours * 3_600_000) {
      await client.query(
        `
        UPDATE public.message_logs
        SET status = 'skipped_cooldown', error_message = 'Within cafe messaging cooldown window'
        WHERE id = $1
        `,
        [row.id],
      );
      if (row.automation_execution_id) {
        await client.query(
          `UPDATE public.automation_executions SET status = 'skipped_cooldown', reason = 'Within cafe cooldown window' WHERE id = $1`,
          [row.automation_execution_id],
        );
      }
      if (row.campaign_id) {
        await refreshCampaignCompletion(client, row.campaign_id);
      }
      return { status: 'skipped_cooldown' };
    }
  }

  if (!row.provider_mode || row.connection_status !== 'connected') {
    await client.query(
      `
      UPDATE public.message_logs
      SET status = 'failed', error_code = 'WA_NOT_CONNECTED', error_message = 'WhatsApp provider is not connected'
      WHERE id = $1
      `,
      [row.id],
    );
    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'failed', reason = 'WhatsApp provider not connected' WHERE id = $1`,
        [row.automation_execution_id],
      );
    }
    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }
    return { status: 'failed' };
  }

  if (!row.template_name || !row.body_text) {
    await client.query(
      `
      UPDATE public.message_logs
      SET status = 'failed', error_code = 'TEMPLATE_MISSING', error_message = 'Message template not found'
      WHERE id = $1
      `,
      [row.id],
    );
    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'failed', reason = 'Template missing' WHERE id = $1`,
        [row.automation_execution_id],
      );
    }
    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }
    return { status: 'failed' };
  }

  if (row.provider_mode === 'meta_cloud' && row.template_status !== 'approved') {
    await client.query(
      `
      UPDATE public.message_logs
      SET status = 'failed', error_code = 'TEMPLATE_UNAPPROVED', error_message = 'Template must be approved by Meta before sending'
      WHERE id = $1
      `,
      [row.id],
    );
    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'failed', reason = 'Template unapproved' WHERE id = $1`,
        [row.automation_execution_id],
      );
    }
    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }
    return { status: 'failed' };
  }

  const orderedVariables = resolveOrderedTemplateVariables(
    row.body_text,
    row.variable_mapping ?? {},
    {
      customerFullName: row.full_name,
      cafeName: row.cafe_name,
      couponCode: row.coupon_code,
      offerSummary: row.coupon_description,
    },
  );

  try {
    const provider = getMessagingProvider(row.provider_mode);
    const sendRes = await provider.sendTemplateMessage({
      toPhoneE164: row.phone_e164,
      templateName: row.template_name,
      language: row.template_language ?? 'en',
      orderedVariables,
      account: {
        providerMode: row.provider_mode,
        wabaId: row.waba_id,
        phoneNumberId: row.phone_number_id,
        displayPhoneNumber: row.display_phone_number,
        encryptedAccessToken: row.encrypted_access_token,
      },
    });

    await client.query(
      `
      UPDATE public.message_logs
      SET
        status = 'sent',
        provider_message_id = $2,
        sent_at = $3
      WHERE id = $1
      `,
      [row.id, sendRes.providerMessageId, sendRes.acceptedAt],
    );

    await client.query(
      `
      UPDATE public.customers
      SET last_marketing_sent_at = $2
      WHERE id = $1
      `,
      [row.customer_id, sendRes.acceptedAt],
    );

    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'sent' WHERE id = $1`,
        [row.automation_execution_id],
      );
    }

    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }

    return { status: 'sent', providerMessageId: sendRes.providerMessageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'WhatsApp send failed';
    await client.query(
      `
      UPDATE public.message_logs
      SET status = 'failed', error_code = 'PROVIDER_ERROR', error_message = $2
      WHERE id = $1
      `,
      [row.id, message.slice(0, 300)],
    );
    if (row.automation_execution_id) {
      await client.query(
        `UPDATE public.automation_executions SET status = 'failed', reason = $2 WHERE id = $1`,
        [row.automation_execution_id, message.slice(0, 200)],
      );
    }
    if (row.campaign_id) {
      await refreshCampaignCompletion(client, row.campaign_id);
    }
    return { status: 'failed' };
  }
}

export async function refreshCampaignCompletion(client: PoolClient, campaignId: string) {
  const remainingRes = await client.query<{ queued_count: string }>(
    `
    SELECT count(*)::text AS queued_count
    FROM public.message_logs
    WHERE campaign_id = $1 AND status = 'queued'
    `,
    [campaignId],
  );
  if (Number(remainingRes.rows[0]?.queued_count ?? '0') === 0) {
    await client.query(
      `
      UPDATE public.campaigns
      SET status = 'completed', completed_at = coalesce(completed_at, now())
      WHERE id = $1 AND status IN ('queued', 'sending')
      `,
      [campaignId],
    );
  }
}

const OPT_OUT_KEYWORDS = new Set(['STOP', 'UNSUBSCRIBE', 'OPTOUT', 'OPT OUT', 'CANCEL']);

export interface MetaWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string };
        statuses?: Array<{
          id?: string;
          status?: 'sent' | 'delivered' | 'read' | 'failed';
          timestamp?: string;
          errors?: Array<{ code?: number; title?: string; message?: string }>;
        }>;
        messages?: Array<{
          from?: string;
          type?: string;
          text?: { body?: string };
        }>;
      };
    }>;
  }>;
}

export async function applyMetaWebhookPayload(client: PoolClient, body: MetaWebhookBody) {
  let updatedStatuses = 0;
  let recordedOptOuts = 0;

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value) continue;

      for (const st of value.statuses ?? []) {
        if (!st.id || !st.status) continue;
        const eventTs = st.timestamp
          ? new Date(Number(st.timestamp) * 1000)
          : new Date();

        if (st.status === 'delivered') {
          const r = await client.query(
            `
            UPDATE public.message_logs
            SET
              status = CASE WHEN status = 'read' THEN 'read' ELSE 'delivered' END,
              delivered_at = coalesce(delivered_at, $2)
            WHERE provider_message_id = $1
            `,
            [st.id, eventTs],
          );
          updatedStatuses += r.rowCount ?? 0;
        } else if (st.status === 'read') {
          const r = await client.query(
            `
            UPDATE public.message_logs
            SET
              status = 'read',
              delivered_at = coalesce(delivered_at, $2),
              read_at = coalesce(read_at, $2)
            WHERE provider_message_id = $1
            `,
            [st.id, eventTs],
          );
          updatedStatuses += r.rowCount ?? 0;
        } else if (st.status === 'failed') {
          const errMsg = st.errors?.[0]?.title ?? st.errors?.[0]?.message ?? 'Delivery failed';
          const errCode = st.errors?.[0]?.code ? String(st.errors[0].code) : 'META_FAILED';
          const r = await client.query(
            `
            UPDATE public.message_logs
            SET status = 'failed', error_code = $2, error_message = $3
            WHERE provider_message_id = $1
            `,
            [st.id, errCode, errMsg],
          );
          updatedStatuses += r.rowCount ?? 0;
        }
      }

      const phoneNumberId = value.metadata?.phone_number_id;
      for (const msg of value.messages ?? []) {
        const text = msg.text?.body?.trim().toUpperCase();
        if (!msg.from || !text || !OPT_OUT_KEYWORDS.has(text)) continue;

        const senderPhone = msg.from.startsWith('+') ? msg.from : `+${msg.from.replace(/\D/g, '')}`;

        const matchingCustomers = phoneNumberId
          ? await client.query<{ id: string; restaurant_id: string }>(
              `
              SELECT c.id, c.restaurant_id
              FROM public.customers c
              JOIN public.whatsapp_accounts wa ON wa.restaurant_id = c.restaurant_id
              WHERE wa.phone_number_id = $1 AND c.phone_e164 = $2
              `,
              [phoneNumberId, senderPhone],
            )
          : await client.query<{ id: string; restaurant_id: string }>(
              `
              SELECT id, restaurant_id
              FROM public.customers
              WHERE phone_e164 = $1
              `,
              [senderPhone],
            );

        for (const cust of matchingCustomers.rows) {
          await recordCustomerOptOut(
            client,
            cust.restaurant_id,
            cust.id,
            `WhatsApp reply "${text}"`,
          );
          recordedOptOuts++;
        }
      }
    }
  }

  return { updatedStatuses, recordedOptOuts };
}

export async function recordCustomerOptOut(
  client: PoolClient,
  restaurantId: string,
  customerId: string,
  source: string,
) {
  await client.query(
    `
    UPDATE public.customers
    SET consent_status = 'opted_out'
    WHERE id = $1 AND restaurant_id = $2
    `,
    [customerId, restaurantId],
  );

  await client.query(
    `
    INSERT INTO public.customer_consents (
      restaurant_id,
      customer_id,
      status,
      source,
      purpose,
      withdrawn_at
    )
    VALUES ($1, $2, 'opted_out', $3, 'whatsapp_promotional_campaigns', now())
    `,
    [restaurantId, customerId, source],
  );
}
