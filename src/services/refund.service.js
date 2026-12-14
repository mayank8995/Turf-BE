import { env } from '../config/env.js';

/**
 * Refund policy for a cancellation (pure function, no I/O).
 *  - cancelled >= 24h before the slot          → 100%
 *  - cancelled < 24h, chance of rain > 60%      → 100% ("rain check")
 *  - cancelled < 24h otherwise                  → 50%
 * Started slots are rejected before this is called.
 *
 * @param {{ amount: number, minutesUntilStart: number, rainChance: number | null }} input
 */
export function computeRefund({ amount, minutesUntilStart, rainChance }) {
  const { fullRefundHours, lateCancelPercent, rainThreshold } = env.refund;

  let percent;
  let reason;
  if (minutesUntilStart >= fullRefundHours * 60) {
    percent = 100;
    reason = 'EARLY_CANCELLATION';
  } else if (rainChance !== null && rainChance > rainThreshold) {
    percent = 100;
    reason = 'RAIN_CHECK';
  } else {
    percent = lateCancelPercent;
    reason = 'LATE_CANCELLATION';
  }

  return {
    percent,
    reason,
    amount: Math.round(amount * percent) / 100, // 2 decimal places
  };
}

export function describeRefund({ percent, reason, amount }, rainChance) {
  const { fullRefundHours, rainThreshold } = env.refund;
  switch (reason) {
    case 'EARLY_CANCELLATION':
      return `Cancelling ${fullRefundHours}+ hours before the slot: full refund of ${amount}.`;
    case 'RAIN_CHECK':
      return `Rain check: ${rainChance}% chance of rain (above ${rainThreshold}%), so you get a full refund of ${amount}.`;
    default:
      return `Cancelling less than ${fullRefundHours} hours before the slot: ${percent}% refund of ${amount}.`;
  }
}
