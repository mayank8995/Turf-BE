// Hourly slots for a turf on a date: free / booked / past, with chance of rain.
// Used by the slots API and by Facebook promotions, so both always agree.
import { Booking, ACTIVE_BOOKING_STATUSES } from '../models/booking.model.js';
import { env } from '../config/env.js';
import { generateSlots, nowInTimezone, toMinutes } from '../utils/time.js';
import { getHourlyRainChance, rainChanceForSlot } from './weather.service.js';

export function isPast(date, startTime, now) {
  return date < now.date || (date === now.date && toMinutes(startTime) <= now.minutes);
}

export function isRainy(rainChance) {
  return rainChance !== null && rainChance > env.booking.rainWarningThreshold;
}

export function weatherFor(turf, date) {
  const [lng, lat] = turf.location.coordinates;
  return getHourlyRainChance({ lat, lng, date });
}

/**
 * @param options.withWeather false to skip the weather lookup (rainChance is then null), for
 *                            callers that only need free/booked and must answer fast.
 * @returns {Promise<{ weather, slots: Array<{ startTime, endTime, status, available, price, rainChance, rainWarning }> }>}
 */
export async function getSlotsForDate(turf, date, { withWeather = true } = {}) {
  // Weather and bookings are independent: fetch in parallel. Weather never throws.
  const [weather, bookings] = await Promise.all([
    withWeather ? weatherFor(turf, date) : { available: false },
    Booking.find({ turf: turf._id, date, status: { $in: ACTIVE_BOOKING_STATUSES } }).select('startTime'),
  ]);

  const booked = new Set(bookings.map((b) => b.startTime));
  const now = nowInTimezone(env.timezone);

  const slots = generateSlots(turf.openingTime, turf.closingTime).map((slot) => {
    const status = isPast(date, slot.startTime, now) ? 'past' : booked.has(slot.startTime) ? 'booked' : 'free';
    const rainChance = rainChanceForSlot(weather, slot.startTime);
    return {
      ...slot,
      status,
      available: status === 'free',
      price: turf.pricePerHour,
      rainChance,
      rainWarning: isRainy(rainChance),
    };
  });

  return { weather, slots };
}
