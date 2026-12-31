import type { AutomationTriggerType, RfmThresholdConfig } from '@cafepulse/shared';
import type { PoolClient } from 'pg';

export interface AutomationConfig {
  lookbackDays?: number;
  daysBeforeBirthday?: number;
  minDaysAfterFirstOrder?: number;
  maxDaysAfterFirstOrder?: number;
  inactivityDays?: number;
  targetOrders?: number;
  targetSpend?: number;
  variableMapping?: Record<string, unknown>;
}

const TRIGGER_PRIORITY: Record<AutomationTriggerType, number> = {
  birthday: 1,
  welcome: 2,
  second_visit: 3,
  loyalty_milestone: 4,
  high_value: 5,
  win_back: 6,
};

function getLocalMonthDayAndYear(date: Date, timeZone: string, offsetDays = 0) {
  const target = new Date(date.getTime() + offsetDays * 86_400_000);
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(target);
  const [year, month, day] = formatted.split('-');
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
  };
}

export interface EvaluateAutomationsResult {
  rulesEvaluated: number;
  queuedMessageLogIds: string[];
  skippedCooldownCount: number;
  alreadyExecutedSkippedCount: number;
}

/**
 * Evaluates all active automation rules for a restaurant, enforces deterministic
 * idempotency keys and cafe-wide cooldown guards, and queues eligible message logs.
 */
export async function evaluateAutomationsForRestaurant(
  client: PoolClient,
  restaurantId: string,
  referenceDate: Date = new Date(),
): Promise<EvaluateAutomationsResult> {
  const restRes = await client.query<{
    timezone: string;
    messaging_cooldown_hours: number;
    rfm_config: RfmThresholdConfig | null;
  }>(
    `
    SELECT timezone, messaging_cooldown_hours, rfm_config
    FROM public.restaurants
    WHERE id = $1
    LIMIT 1
    `,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    return {
      rulesEvaluated: 0,
      queuedMessageLogIds: [],
      skippedCooldownCount: 0,
      alreadyExecutedSkippedCount: 0,
    };
  }

  const rulesRes = await client.query<{
    id: string;
    name: string;
    trigger_type: AutomationTriggerType;
    template_id: string | null;
    coupon_id: string | null;
    config: AutomationConfig;
  }>(
    `
    SELECT id, name, trigger_type, template_id, coupon_id, config
    FROM public.automation_rules
    WHERE restaurant_id = $1 AND is_active = true
    `,
    [restaurantId],
  );

  const rules = [...rulesRes.rows].sort(
    (a, b) => TRIGGER_PRIORITY[a.trigger_type] - TRIGGER_PRIORITY[b.trigger_type],
  );

  const queuedMessageLogIds: string[] = [];
  let skippedCooldownCount = 0;
  let alreadyExecutedSkippedCount = 0;
  const sentThisRun = new Set<string>();

  for (const rule of rules) {
    if (!rule.template_id) continue;
    const cfg = rule.config ?? {};

    let candidates: Array<{
      customer_id: string;
      phone_e164: string;
      last_marketing_sent_at: Date | null;
      idempotency_key: string;
    }> = [];

    if (rule.trigger_type === 'welcome') {
      const lookbackDays = cfg.lookbackDays ?? 7;
      const since = new Date(referenceDate.getTime() - lookbackDays * 86_400_000);
      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
      }>(
        `
        SELECT id AS customer_id, phone_e164, last_marketing_sent_at
        FROM public.customers
        WHERE restaurant_id = $1
          AND consent_status = 'opted_in'
          AND created_at >= $2
          AND created_at <= $3
        `,
        [restaurantId, since, referenceDate],
      );
      candidates = res.rows.map((r) => ({
        ...r,
        idempotency_key: `auto:${rule.id}:welcome:${r.customer_id}`,
      }));
    } else if (rule.trigger_type === 'birthday') {
      const offsetDays = cfg.daysBeforeBirthday ?? 0;
      const target = getLocalMonthDayAndYear(referenceDate, rest.timezone, offsetDays);
      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
      }>(
        `
        SELECT id AS customer_id, phone_e164, last_marketing_sent_at
        FROM public.customers
        WHERE restaurant_id = $1
          AND consent_status = 'opted_in'
          AND birthday IS NOT NULL
          AND EXTRACT(MONTH FROM birthday) = $2
          AND EXTRACT(DAY FROM birthday) = $3
        `,
        [restaurantId, target.month, target.day],
      );
      candidates = res.rows.map((r) => ({
        ...r,
        idempotency_key: `auto:${rule.id}:birthday:${r.customer_id}:${target.year}`,
      }));
    } else if (rule.trigger_type === 'second_visit') {
      const minDays = cfg.minDaysAfterFirstOrder ?? 3;
      const maxDays = cfg.maxDaysAfterFirstOrder ?? 30;
      const maxLastOrderAt = new Date(referenceDate.getTime() - minDays * 86_400_000);
      const minLastOrderAt = new Date(referenceDate.getTime() - maxDays * 86_400_000);

      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
      }>(
        `
        SELECT c.id AS customer_id, c.phone_e164, c.last_marketing_sent_at
        FROM public.customers c
        JOIN public.customer_metrics cm ON cm.customer_id = c.id
        WHERE c.restaurant_id = $1
          AND c.consent_status = 'opted_in'
          AND c.analytics_scope = 'transactions'
          AND cm.order_count = 1
          AND cm.last_order_at <= $2
          AND cm.last_order_at >= $3
        `,
        [restaurantId, maxLastOrderAt, minLastOrderAt],
      );
      candidates = res.rows.map((r) => ({
        ...r,
        idempotency_key: `auto:${rule.id}:second_visit:${r.customer_id}`,
      }));
    } else if (rule.trigger_type === 'win_back') {
      const inactivityDays = cfg.inactivityDays ?? rest.rfm_config?.inactivityWinbackDays ?? 21;
      const cutoff = new Date(referenceDate.getTime() - inactivityDays * 86_400_000);

      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
        last_order_at: Date;
      }>(
        `
        SELECT c.id AS customer_id, c.phone_e164, c.last_marketing_sent_at, cm.last_order_at
        FROM public.customers c
        JOIN public.customer_metrics cm ON cm.customer_id = c.id
        WHERE c.restaurant_id = $1
          AND c.consent_status = 'opted_in'
          AND c.analytics_scope = 'transactions'
          AND cm.last_order_at <= $2
        `,
        [restaurantId, cutoff],
      );
      candidates = res.rows.map((r) => ({
        customer_id: r.customer_id,
        phone_e164: r.phone_e164,
        last_marketing_sent_at: r.last_marketing_sent_at,
        idempotency_key: `auto:${rule.id}:win_back:${r.customer_id}:cycle:${new Date(
          r.last_order_at,
        )
          .toISOString()
          .slice(0, 10)}`,
      }));
    } else if (rule.trigger_type === 'loyalty_milestone') {
      const targetOrders = cfg.targetOrders ?? 5;
      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
      }>(
        `
        SELECT c.id AS customer_id, c.phone_e164, c.last_marketing_sent_at
        FROM public.customers c
        JOIN public.customer_metrics cm ON cm.customer_id = c.id
        WHERE c.restaurant_id = $1
          AND c.consent_status = 'opted_in'
          AND c.analytics_scope = 'transactions'
          AND cm.order_count >= $2
        `,
        [restaurantId, targetOrders],
      );
      candidates = res.rows.map((r) => ({
        ...r,
        idempotency_key: `auto:${rule.id}:loyalty:${r.customer_id}:orders:${targetOrders}`,
      }));
    } else if (rule.trigger_type === 'high_value') {
      const targetSpend = cfg.targetSpend ?? 5000;
      const res = await client.query<{
        customer_id: string;
        phone_e164: string;
        last_marketing_sent_at: Date | null;
      }>(
        `
        SELECT c.id AS customer_id, c.phone_e164, c.last_marketing_sent_at
        FROM public.customers c
        JOIN public.customer_metrics cm ON cm.customer_id = c.id
        WHERE c.restaurant_id = $1
          AND c.consent_status = 'opted_in'
          AND c.analytics_scope = 'transactions'
          AND cm.total_spent >= $2
        `,
        [restaurantId, targetSpend],
      );
      candidates = res.rows.map((r) => ({
        ...r,
        idempotency_key: `auto:${rule.id}:high_value:${r.customer_id}:spend:${targetSpend}`,
      }));
    }

    for (const candidate of candidates) {
      const existingExec = await client.query<{ id: string }>(
        `
        SELECT id
        FROM public.automation_executions
        WHERE restaurant_id = $1 AND idempotency_key = $2
        LIMIT 1
        `,
        [restaurantId, candidate.idempotency_key],
      );
      if (existingExec.rows.length > 0) {
        alreadyExecutedSkippedCount++;
        continue;
      }

      const inCooldownWindow =
        sentThisRun.has(candidate.customer_id) ||
        (candidate.last_marketing_sent_at !== null &&
          referenceDate.getTime() - new Date(candidate.last_marketing_sent_at).getTime() <
            rest.messaging_cooldown_hours * 3_600_000);

      if (inCooldownWindow) {
        await client.query(
          `
          INSERT INTO public.automation_executions (
            restaurant_id,
            automation_rule_id,
            customer_id,
            idempotency_key,
            status,
            reason
          )
          VALUES ($1, $2, $3, $4, 'skipped_cooldown', 'Within cafe frequency cooldown window')
          ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING
          `,
          [restaurantId, rule.id, candidate.customer_id, candidate.idempotency_key],
        );
        skippedCooldownCount++;
        continue;
      }

      const execRes = await client.query<{ id: string }>(
        `
        INSERT INTO public.automation_executions (
          restaurant_id,
          automation_rule_id,
          customer_id,
          idempotency_key,
          status
        )
        VALUES ($1, $2, $3, $4, 'queued')
        ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING
        RETURNING id
        `,
        [restaurantId, rule.id, candidate.customer_id, candidate.idempotency_key],
      );

      const executionId = execRes.rows[0]?.id;
      if (!executionId) {
        alreadyExecutedSkippedCount++;
        continue;
      }

      sentThisRun.add(candidate.customer_id);

      const logRes = await client.query<{ id: string }>(
        `
        INSERT INTO public.message_logs (
          restaurant_id,
          automation_execution_id,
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
          restaurantId,
          executionId,
          candidate.customer_id,
          candidate.phone_e164,
          rule.template_id,
          candidate.idempotency_key,
        ],
      );

      if (logRes.rows[0]?.id) {
        queuedMessageLogIds.push(logRes.rows[0].id);
      }
    }
  }

  return {
    rulesEvaluated: rules.length,
    queuedMessageLogIds,
    skippedCooldownCount,
    alreadyExecutedSkippedCount,
  };
}
