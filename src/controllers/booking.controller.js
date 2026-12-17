import { Booking, ACTIVE_BOOKING_STATUSES } from '../models/booking.model.js';
import { Turf } from '../models/turf.model.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { daysBetween, nowInTimezone, toMinutes } from '../utils/time.js';
import { getHourlyRainChance, rainChanceForSlot } from '../services/weather.service.js';
import { computeRefund, describeRefund } from '../services/refund.service.js';
import { syncPromotionsFor } from '../services/promotionSync.service.js';

async function findOwnBooking(id, userId) {
  const booking = await Booking.findById(id);
  if (!booking) throw new ApiError(404, 'Booking not found');
  if (!booking.user.equals(userId)) throw new ApiError(403, 'You can only manage your own bookings');
  return booking;
}

function minutesUntilStart(booking) {
  const now = nowInTimezone(env.timezone);
  return daysBetween(now.date, booking.date) * 1440 + toMinutes(booking.startTime) - now.minutes;
}

/**
 * Rain chance used for the rain check: the live forecast, or, if the weather API is
 * slow/down, the forecast captured when the booking was made.
 */
async function rainChanceForRefund(booking) {
  const turf = await Turf.findById(booking.turf);
  if (turf?.location?.coordinates) {
    const [lng, lat] = turf.location.coordinates;
    const weather = await getHourlyRainChance({ lat, lng, date: booking.date });
    const live = rainChanceForSlot(weather, booking.startTime);
    if (live !== null) return { rainChance: live, rainSource: 'live_forecast' };
  }
  const snapshot = booking.weatherAtBooking?.rainChance ?? null;
  return { rainChance: snapshot, rainSource: snapshot === null ? 'unavailable' : 'forecast_at_booking' };
}

async function buildRefundQuote(booking) {
  if (!ACTIVE_BOOKING_STATUSES.includes(booking.status)) {
    throw new ApiError(409, `Booking is already ${booking.status}`, { code: 'BOOKING_NOT_ACTIVE' });
  }

  const minutes = minutesUntilStart(booking);
  if (minutes <= 0) {
    throw new ApiError(400, 'This slot has already started and can no longer be cancelled', {
      code: 'SLOT_STARTED',
    });
  }

  // Weather only matters for late cancellations; skip the API call otherwise.
  const isLate = minutes < env.refund.fullRefundHours * 60;
  const { rainChance, rainSource } = isLate
    ? await rainChanceForRefund(booking)
    : { rainChance: null, rainSource: 'not_needed' };

  const refund = computeRefund({ amount: booking.amount, minutesUntilStart: minutes, rainChance });
  return {
    booking: booking._id,
    amountPaid: booking.amount,
    refundPercent: refund.percent,
    refundAmount: refund.amount,
    reason: refund.reason,
    message: describeRefund(refund, rainChance),
    hoursUntilStart: Math.round((minutes / 60) * 10) / 10,
    rainChance,
    rainSource,
  };
}

// GET /bookings — the logged-in user's bookings, newest first
export async function listMyBookings(req, res) {
  const filter = { user: req.user.id };
  if (req.query.status) filter.status = String(req.query.status);
  const bookings = await Booking.find(filter).sort({ date: -1, startTime: -1 });
  res.json({ success: true, data: bookings });
}

// GET /bookings/:id/refund-quote — what the user would get back; shown before they confirm.
export async function getRefundQuote(req, res) {
  const booking = await findOwnBooking(req.params.id, req.user.id);
  res.json({ success: true, data: await buildRefundQuote(booking) });
}

// POST /bookings/:id/cancel  { expectedRefundAmount }
// The client sends back the refund amount it showed the user. If the quote has changed since
// (e.g. the 24h mark passed or the forecast changed), nothing is cancelled and the new quote is returned.
export async function cancelBooking(req, res) {
  const expected = req.body?.expectedRefundAmount;
  if (typeof expected !== 'number' || !Number.isFinite(expected)) {
    throw new ApiError(
      400,
      'expectedRefundAmount is required: show the user the refund quote and send back its refundAmount to confirm'
    );
  }

  const booking = await findOwnBooking(req.params.id, req.user.id);
  const quote = await buildRefundQuote(booking);

  if (expected !== quote.refundAmount) {
    throw new ApiError(409, `The refund is now ${quote.refundAmount}, not ${expected}. Please confirm again.`, {
      code: 'REFUND_CHANGED',
      details: quote,
    });
  }

  const now = new Date();
  // Atomic: only an active booking can be cancelled, so a double-click can't refund twice.
  const cancelled = await Booking.findOneAndUpdate(
    { _id: booking._id, user: booking.user, status: { $in: ACTIVE_BOOKING_STATUSES } },
    {
      $set: {
        status: 'cancelled',
        cancelledAt: now,
        refund: {
          percent: quote.refundPercent,
          amount: quote.refundAmount,
          reason: quote.reason,
          rainChance: quote.rainChance,
          status: 'simulated', // no payment provider yet
          processedAt: now,
        },
      },
    },
    { returnDocument: 'after', runValidators: true }
  );
  if (!cancelled) {
    throw new ApiError(409, 'Booking was already cancelled', { code: 'BOOKING_NOT_ACTIVE' });
  }

  // The slot is free again: show it as free in any Facebook post for this day. Not awaited.
  syncPromotionsFor(cancelled.turf, cancelled.date);

  res.json({
    success: true,
    data: cancelled,
    message: `Booking cancelled. ${quote.message} (simulated refund, no money moved)`,
  });
}
