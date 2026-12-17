import { Turf } from '../models/turf.model.js';
import { Booking, ACTIVE_BOOKING_STATUSES } from '../models/booking.model.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { generateSlots, isValidDate, isValidTime, nowInTimezone } from '../utils/time.js';
import { rainChanceForSlot } from '../services/weather.service.js';
import { getSlotsForDate, isPast, isRainy, weatherFor } from '../services/slot.service.js';
import { syncPromotionsFor } from '../services/promotionSync.service.js';

const RAIN_RISK_CODE = 'RAIN_RISK_UNACKNOWLEDGED';

async function findActiveTurf(id) {
  const turf = await Turf.findById(id);
  if (!turf || !turf.isActive) throw new ApiError(404, 'Turf not found');
  return turf;
}

function assertDate(date) {
  if (!isValidDate(date)) throw new ApiError(400, 'date must be a valid date in YYYY-MM-DD format');
}

function weatherSummary(weather) {
  return weather.available
    ? { available: true, source: weather.source }
    : { available: false, reason: weather.reason };
}

// GET /turfs/:id/slots?date=YYYY-MM-DD
export async function getSlots(req, res) {
  const date = req.query.date ?? nowInTimezone(env.timezone).date;
  assertDate(date);
  const turf = await findActiveTurf(req.params.id);

  const { weather, slots } = await getSlotsForDate(turf, date);

  res.json({
    success: true,
    data: {
      turf: turf._id,
      date,
      timezone: env.timezone,
      rainWarningThreshold: env.booking.rainWarningThreshold,
      weather: weatherSummary(weather),
      slots,
    },
  });
}

// POST /turfs/:id/bookings  { date, startTime, acknowledgeRainRisk? }
export async function createBooking(req, res) {
  const { date, startTime, acknowledgeRainRisk } = req.body ?? {};
  assertDate(date);
  if (!isValidTime(startTime)) throw new ApiError(400, 'startTime must be in 24-hour HH:mm format');

  const turf = await findActiveTurf(req.params.id);
  const slot = generateSlots(turf.openingTime, turf.closingTime).find((s) => s.startTime === startTime);
  if (!slot) throw new ApiError(400, `${startTime} is not a valid slot for this turf`);
  if (isPast(date, startTime, nowInTimezone(env.timezone))) {
    throw new ApiError(400, 'Cannot book a slot in the past');
  }

  const taken = await Booking.exists({
    turf: turf._id,
    date,
    startTime,
    status: { $in: ACTIVE_BOOKING_STATUSES },
  });
  if (taken) throw new ApiError(409, 'This slot is already booked', { code: 'SLOT_TAKEN' });

  // If the weather API is slow or down, rainChance is null and the booking goes ahead.
  const weather = await weatherFor(turf, date);
  const rainChance = rainChanceForSlot(weather, startTime);
  const acknowledged = acknowledgeRainRisk === true;

  if (isRainy(rainChance) && !acknowledged) {
    throw new ApiError(
      409,
      `There is a ${rainChance}% chance of rain at ${startTime} on ${date}. ` +
        'Resend with "acknowledgeRainRisk": true to book anyway.',
      { code: RAIN_RISK_CODE, details: { rainChance, threshold: env.booking.rainWarningThreshold } }
    );
  }

  const booking = new Booking({
    turf: turf._id,
    user: req.user.id,
    date,
    startTime: slot.startTime,
    endTime: slot.endTime,
    amount: turf.pricePerHour,
    weatherAtBooking: { available: weather.available, rainChance, checkedAt: new Date() },
    rainRiskAcknowledged: isRainy(rainChance) && acknowledged,
  });

  try {
    await booking.save();
  } catch (err) {
    // Lost a race with another request for the same slot (unique index).
    if (err.code === 11000) throw new ApiError(409, 'This slot is already booked', { code: 'SLOT_TAKEN' });
    throw err;
  }

  // Mark the slot as booked in any Facebook post for this day. Background: not awaited.
  syncPromotionsFor(turf._id, date);

  res.status(201).json({
    success: true,
    data: booking,
    weather: weatherSummary(weather),
    ...(rainChance === null && { warning: 'Weather forecast unavailable; booked without a rain check.' }),
  });
}
