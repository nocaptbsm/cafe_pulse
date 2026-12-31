import {
  computeCustomerRfm,
  DEFAULT_RFM_CONFIG_BY_CAFE_TYPE,
  type CafeType,
  type RfmThresholdConfig,
} from '@cafepulse/shared';
import type { PoolClient } from 'pg';

export interface RecomputeSummary {
  scoredCustomers: number;
  segmentCounts: Record<string, number>;
}

/**
 * Recomputes deterministic customer_metrics, RFM scores, and system segment memberships
 * strictly from recorded transactions without inventing metrics for basic_only customers.
 */
export async function recomputeRestaurantIntelligence(
  client: PoolClient,
  restaurantId: string,
  referenceDate: Date = new Date(),
): Promise<RecomputeSummary> {
  const restRes = await client.query<{
    cafe_type: CafeType;
    rfm_config: RfmThresholdConfig | null;
  }>(
    `
    SELECT cafe_type, rfm_config
    FROM public.restaurants
    WHERE id = $1
    LIMIT 1
    `,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  const config: RfmThresholdConfig =
    rest?.rfm_config ?? DEFAULT_RFM_CONFIG_BY_CAFE_TYPE[rest?.cafe_type ?? 'specialty_coffee'];

  const aggRes = await client.query<{
    customer_id: string;
    order_count: string;
    total_spent: string;
    aov: string;
    first_order_at: Date;
    last_order_at: Date;
  }>(
    `
    SELECT
      o.customer_id,
      count(o.id)::text AS order_count,
      coalesce(sum(o.order_amount), 0)::text AS total_spent,
      coalesce(avg(o.order_amount), 0)::text AS aov,
      min(o.order_date) AS first_order_at,
      max(o.order_date) AS last_order_at
    FROM public.orders o
    WHERE o.restaurant_id = $1
    GROUP BY o.customer_id
    `,
    [restaurantId],
  );

  // Remove stale metrics for customers who have zero recorded orders
  await client.query(
    `
    DELETE FROM public.customer_metrics cm
    WHERE cm.restaurant_id = $1
      AND NOT EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.restaurant_id = $1 AND o.customer_id = cm.customer_id
      )
    `,
    [restaurantId],
  );

  const segmentBuckets: Record<string, string[]> = {
    champions: [],
    potential_loyalists: [],
    at_risk: [],
    one_time: [],
    lost_dormant: [],
  };

  if (aggRes.rows.length > 0) {
    const CHUNK = 500;
    for (let i = 0; i < aggRes.rows.length; i += CHUNK) {
      const slice = aggRes.rows.slice(i, i + CHUNK);
      const values: unknown[] = [];
      const placeholders: string[] = [];

      slice.forEach((row, idx) => {
        const orderCount = Number(row.order_count);
        const totalSpent = Math.round(Number(row.total_spent) * 100) / 100;
        const aov = Math.round(Number(row.aov) * 100) / 100;
        const lastOrderAt = new Date(row.last_order_at);

        const rfm = computeCustomerRfm(
          { orderCount, totalSpent, lastOrderAt },
          config,
          referenceDate,
        );

        if (rfm.segmentKey && segmentBuckets[rfm.segmentKey]) {
          segmentBuckets[rfm.segmentKey]!.push(row.customer_id);
        }

        const base = idx * 13;
        placeholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, now())`,
        );
        values.push(
          row.customer_id,
          restaurantId,
          totalSpent,
          orderCount,
          aov,
          row.first_order_at,
          lastOrderAt,
          rfm.recencyDays,
          rfm.rfmR,
          rfm.rfmF,
          rfm.rfmM,
          rfm.rfmScore,
          rfm.segmentKey,
        );
      });

      await client.query(
        `
        INSERT INTO public.customer_metrics (
          customer_id,
          restaurant_id,
          total_spent,
          order_count,
          aov,
          first_order_at,
          last_order_at,
          recency_days,
          rfm_r,
          rfm_f,
          rfm_m,
          rfm_score,
          segment_key,
          metrics_computed_at
        )
        VALUES ${placeholders.join(', ')}
        ON CONFLICT (customer_id) DO UPDATE SET
          total_spent = EXCLUDED.total_spent,
          order_count = EXCLUDED.order_count,
          aov = EXCLUDED.aov,
          first_order_at = EXCLUDED.first_order_at,
          last_order_at = EXCLUDED.last_order_at,
          recency_days = EXCLUDED.recency_days,
          rfm_r = EXCLUDED.rfm_r,
          rfm_f = EXCLUDED.rfm_f,
          rfm_m = EXCLUDED.rfm_m,
          rfm_score = EXCLUDED.rfm_score,
          segment_key = EXCLUDED.segment_key,
          metrics_computed_at = now()
        `,
        values,
      );
    }
  }

  // Refresh system preset segment memberships & cached counts
  const segmentsRes = await client.query<{ id: string; key: string }>(
    `
    SELECT id, key
    FROM public.customer_segments
    WHERE restaurant_id = $1 AND is_system = true
    `,
    [restaurantId],
  );

  const segmentCounts: Record<string, number> = {};

  for (const seg of segmentsRes.rows) {
    const memberIds = segmentBuckets[seg.key] ?? [];
    segmentCounts[seg.key] = memberIds.length;

    await client.query(
      'DELETE FROM public.segment_members WHERE restaurant_id = $1 AND segment_id = $2',
      [restaurantId, seg.id],
    );

    if (memberIds.length > 0) {
      await client.query(
        `
        INSERT INTO public.segment_members (restaurant_id, segment_id, customer_id)
        SELECT $1, $2, unnest($3::uuid[])
        ON CONFLICT (segment_id, customer_id) DO NOTHING
        `,
        [restaurantId, seg.id, memberIds],
      );
    }

    await client.query(
      'UPDATE public.customer_segments SET customer_count = $3 WHERE id = $1 AND restaurant_id = $2',
      [seg.id, restaurantId, memberIds.length],
    );
  }

  return {
    scoredCustomers: aggRes.rows.length,
    segmentCounts,
  };
}
