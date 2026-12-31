import type { RfmThresholdConfig } from './constants.js';

export type SystemSegmentKey =
  | 'champions'
  | 'potential_loyalists'
  | 'at_risk'
  | 'one_time'
  | 'lost_dormant';

export interface CustomerAggregateInput {
  orderCount: number;
  totalSpent: number;
  lastOrderAt: Date | null;
}

export interface ComputedRfmResult {
  recencyDays: number | null;
  rfmR: number | null;
  rfmF: number | null;
  rfmM: number | null;
  rfmScore: string | null;
  segmentKey: SystemSegmentKey | null;
}

function scoreAscendingThresholds(value: number, thresholdsDesc: [number, number, number, number]): number {
  if (value >= thresholdsDesc[0]) return 5;
  if (value >= thresholdsDesc[1]) return 4;
  if (value >= thresholdsDesc[2]) return 3;
  if (value >= thresholdsDesc[3]) return 2;
  return 1;
}

function scoreRecency(days: number, thresholdsAsc: [number, number, number, number]): number {
  if (days <= thresholdsAsc[0]) return 5;
  if (days <= thresholdsAsc[1]) return 4;
  if (days <= thresholdsAsc[2]) return 3;
  if (days <= thresholdsAsc[3]) return 2;
  return 1;
}

/**
 * Computes explainable RFM scores and assigns one deterministic primary retention segment.
 */
export function computeCustomerRfm(
  input: CustomerAggregateInput,
  config: RfmThresholdConfig,
  referenceDate: Date = new Date(),
): ComputedRfmResult {
  if (input.orderCount <= 0 || !input.lastOrderAt) {
    return {
      recencyDays: null,
      rfmR: null,
      rfmF: null,
      rfmM: null,
      rfmScore: null,
      segmentKey: null,
    };
  }

  const diffMs = referenceDate.getTime() - input.lastOrderAt.getTime();
  const recencyDays = Math.max(0, Math.floor(diffMs / 86_400_000));

  const rfmR = scoreRecency(recencyDays, config.recencyDays);
  const rfmF = scoreAscendingThresholds(input.orderCount, config.frequencyMin);
  const rfmM = scoreAscendingThresholds(input.totalSpent, config.monetaryMin);
  const rfmScore = `${rfmR}${rfmF}${rfmM}`;

  let segmentKey: SystemSegmentKey;

  if (recencyDays > config.inactivityWinbackDays * 2 || (rfmR === 1 && recencyDays > config.inactivityWinbackDays)) {
    segmentKey = 'lost_dormant';
  } else if (input.orderCount === 1) {
    segmentKey = 'one_time';
  } else if (rfmR >= 4 && rfmF >= 4 && rfmM >= 4) {
    segmentKey = 'champions';
  } else if (recencyDays > config.inactivityWinbackDays || (rfmR <= 2 && (rfmF >= 3 || rfmM >= 3))) {
    segmentKey = 'at_risk';
  } else if (rfmR >= 3 && rfmF >= 2) {
    segmentKey = 'potential_loyalists';
  } else {
    segmentKey = 'at_risk';
  }

  return {
    recencyDays,
    rfmR,
    rfmF,
    rfmM,
    rfmScore,
    segmentKey,
  };
}
