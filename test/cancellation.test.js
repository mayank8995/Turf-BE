// Cancellation + rain-check refund tests. No real DB, no real weather API, fixed clock.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.WEATHERAPI_KEY = ''; // Open-Meteo only here; WeatherAPI has its own tests
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.WEATHER_TIMEOUT_MS = '150';
process.env.FULL_REFUND_HOURS = '24';
process.env.LATE_CANCEL_REFUND_PERCENT = '50';
process.env.RAIN_REFUND_THRESHOLD = '60';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { signToken } = await import('../src/utils/jwt.js');
const { clearWeatherCache } = await import('../src/services/weather.service.js');
const { addDays } = await import('../src/utils/time.js');
const { computeRefund } = await import('../src/services/refund.service.js');

mongoose.set('bufferCommands', false);

// "Now" is 2026-12-14 10:00 in Asia/Kolkata.
const NOW = Date.parse('2026-12-14T04:30:00Z');

const userId = new mongoose.Types.ObjectId();
const otherUserId = new mongoose.Types.ObjectId();
const token = signToken({ _id: userId, role: 'user' });
const otherToken = signToken({ _id: otherUserId, role: 'user' });

const turf = Turf.hydrate({
  _id: new mongoose.Types.ObjectId(),
  owner: new mongoose.Types.ObjectId(),
  name: 'Green Field Arena',
  sports: ['football'],
  address: '12 MG Road, Pune',
  location: { type: 'Point', coordinates: [73.8567, 18.5204] },
  pricePerHour: 1200,
  openingTime: '06:00',
  closingTime: '23:00',
  isActive: true,
});

function makeBooking(overrides = {}) {
  return Booking.hydrate({
    _id: new mongoose.Types.ObjectId(),
    turf: turf._id,
    user: userId,
    date: '2026-12-14',
    startTime: '18:00',
    endTime: '19:00',
    amount: 1200,
    status: 'confirmed',
    weatherAtBooking: { available: true, rainChance: 10, checkedAt: new Date(NOW) },
    rainRiskAcknowledged: false,
    ...overrides,
  });
}

// --- mocks -------------------------------------------------------------------

// Answers like Open-Meteo: hourly data for every date from start_date to end_date.
function openMeteoBody(url, rainFor) {
  const q = new URL(url).searchParams;
  const time = [];
  const precipitation_probability = [];
  for (let d = q.get('start_date'); d <= q.get('end_date'); d = addDays(d, 1)) {
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      time.push(`${d}T${hh}:00`);
      precipitation_probability.push(rainFor(hh, d) ?? 5);
    }
  }
  return { hourly: { time, precipitation_probability } };
}

function mockWeather(rainByHour = {}) {
  return mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    status: 200,
    json: async () => openMeteoBody(url, (hh) => rainByHour[hh]),
  }));
}

function mockWeatherDown() {
  return mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503, json: async () => ({}) }));
}

let booking;
let updateCall;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  clearWeatherCache();
  booking = makeBooking();
  mock.method(Booking, 'findById', async (id) => (String(id) === String(booking._id) ? booking : null));
  mock.method(Turf, 'findById', async () => turf);
  // Simulates the atomic update: succeeds only while the booking is still active.
  updateCall = mock.method(Booking, 'findOneAndUpdate', async (filter, update) => {
    if (!filter.status.$in.includes(booking.status)) return null;
    booking.set(update.$set);
    await booking.validate();
    return booking;
  });
  mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected real network call in test: ${url}`);
  });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const quote = (id = booking._id, t = token) =>
  request(app).get(`/api/v1/bookings/${id}/refund-quote`).set('Authorization', `Bearer ${t}`);
const cancel = (body, id = booking._id, t = token) =>
  request(app).post(`/api/v1/bookings/${id}/cancel`).set('Authorization', `Bearer ${t}`).send(body);

// --- policy ------------------------------------------------------------------

describe('refund policy', () => {
  const H = 60;
  it('gives 100% at 24 hours or more', () => {
    assert.deepEqual(computeRefund({ amount: 1200, minutesUntilStart: 24 * H, rainChance: null }), {
      percent: 100,
      reason: 'EARLY_CANCELLATION',
      amount: 1200,
    });
    assert.equal(computeRefund({ amount: 1200, minutesUntilStart: 72 * H, rainChance: 0 }).percent, 100);
  });

  it('gives 50% under 24 hours', () => {
    assert.deepEqual(computeRefund({ amount: 1200, minutesUntilStart: 24 * H - 1, rainChance: 10 }), {
      percent: 50,
      reason: 'LATE_CANCELLATION',
      amount: 600,
    });
  });

  it('gives 100% under 24 hours when rain chance is above 60% (rain check)', () => {
    assert.deepEqual(computeRefund({ amount: 1200, minutesUntilStart: 2 * H, rainChance: 61 }), {
      percent: 100,
      reason: 'RAIN_CHECK',
      amount: 1200,
    });
  });

  it('does not apply the rain check at exactly 60% or when rain is unknown', () => {
    assert.equal(computeRefund({ amount: 1200, minutesUntilStart: 2 * H, rainChance: 60 }).percent, 50);
    assert.equal(computeRefund({ amount: 1200, minutesUntilStart: 2 * H, rainChance: null }).percent, 50);
  });

  it('rounds to 2 decimal places', () => {
    assert.equal(computeRefund({ amount: 999.99, minutesUntilStart: 60, rainChance: null }).amount, 500);
    assert.equal(computeRefund({ amount: 333, minutesUntilStart: 60, rainChance: null }).amount, 166.5);
  });
});

// --- quote -------------------------------------------------------------------

describe('GET /bookings/:id/refund-quote', () => {
  it('quotes 100% when cancelling 24+ hours ahead, without calling the weather API', async () => {
    booking = makeBooking({ date: '2026-12-15', startTime: '10:00' }); // exactly 24h away
    const res = await quote();
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.refundPercent, 100);
    assert.equal(res.body.data.refundAmount, 1200);
    assert.equal(res.body.data.reason, 'EARLY_CANCELLATION');
    assert.equal(res.body.data.hoursUntilStart, 24);
    assert.equal(res.body.data.rainSource, 'not_needed');
  });

  it('quotes 50% when cancelling under 24 hours with low rain chance', async () => {
    mockWeather({ 18: 30 });
    const res = await quote(); // today 18:00 → 8h away
    assert.equal(res.body.data.refundPercent, 50);
    assert.equal(res.body.data.refundAmount, 600);
    assert.equal(res.body.data.reason, 'LATE_CANCELLATION');
    assert.equal(res.body.data.rainChance, 30);
    assert.equal(res.body.data.hoursUntilStart, 8);
    assert.match(res.body.data.message, /50% refund of 600/);
  });

  it('quotes 100% under 24 hours when the live forecast shows high rain (rain check)', async () => {
    mockWeather({ 18: 85 });
    const res = await quote();
    assert.equal(res.body.data.refundPercent, 100);
    assert.equal(res.body.data.refundAmount, 1200);
    assert.equal(res.body.data.reason, 'RAIN_CHECK');
    assert.equal(res.body.data.rainSource, 'live_forecast');
    assert.match(res.body.data.message, /85% chance of rain/);
  });

  it('uses the forecast from booking time when the weather API is down', async () => {
    mockWeatherDown();
    booking = makeBooking({ weatherAtBooking: { available: true, rainChance: 75 } });
    const res = await quote();
    assert.equal(res.body.data.refundPercent, 100);
    assert.equal(res.body.data.rainSource, 'forecast_at_booking');
  });

  it('falls back to 50% when no forecast is available at all', async () => {
    mockWeatherDown();
    booking = makeBooking({ weatherAtBooking: { available: false, rainChance: null } });
    const res = await quote();
    assert.equal(res.body.data.refundPercent, 50);
    assert.equal(res.body.data.rainSource, 'unavailable');
  });

  it('refuses slots that have already started', async () => {
    for (const startTime of ['10:00', '09:00']) {
      booking = makeBooking({ startTime });
      const res = await quote();
      assert.equal(res.status, 400, startTime);
      assert.equal(res.body.code, 'SLOT_STARTED');
    }
    booking = makeBooking({ date: '2026-12-13', startTime: '20:00' });
    assert.equal((await quote()).body.code, 'SLOT_STARTED');
  });

  it("forbids quoting someone else's booking", async () => {
    const res = await quote(booking._id, otherToken);
    assert.equal(res.status, 403);
  });

  it('returns 404 / 401 as appropriate', async () => {
    assert.equal((await quote(new mongoose.Types.ObjectId())).status, 404);
    const res = await request(app).get(`/api/v1/bookings/${booking._id}/refund-quote`);
    assert.equal(res.status, 401);
  });

  it('refuses an already cancelled booking', async () => {
    booking = makeBooking({ status: 'cancelled' });
    const res = await quote();
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'BOOKING_NOT_ACTIVE');
  });
});

// --- cancel ------------------------------------------------------------------

describe('POST /bookings/:id/cancel', () => {
  it('cancels with the quoted refund and records a simulated refund', async () => {
    mockWeather({ 18: 30 });
    const res = await cancel({ expectedRefundAmount: 600 });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'cancelled');
    assert.equal(res.body.data.refund.amount, 600);
    assert.equal(res.body.data.refund.percent, 50);
    assert.equal(res.body.data.refund.reason, 'LATE_CANCELLATION');
    assert.equal(res.body.data.refund.status, 'simulated');
    assert.ok(res.body.data.cancelledAt);
    assert.match(res.body.message, /simulated refund/);

    // The update is conditional on the booking still being active (atomic cancel).
    const [filter] = updateCall.mock.calls[0].arguments;
    assert.deepEqual(filter.status, { $in: ['pending', 'confirmed'] });
    assert.ok(filter.user.equals(userId));
  });

  it('cancels a rainy slot with a full refund', async () => {
    mockWeather({ 18: 90 });
    const res = await cancel({ expectedRefundAmount: 1200 });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.refund.reason, 'RAIN_CHECK');
    assert.equal(res.body.data.refund.rainChance, 90);
  });

  it('requires the user to confirm the quoted amount', async () => {
    const res = await cancel({});
    assert.equal(res.status, 400);
    assert.match(res.body.message, /expectedRefundAmount is required/);
    assert.equal(updateCall.mock.callCount(), 0);

    assert.equal((await cancel({ expectedRefundAmount: '600' })).status, 400);
  });

  it('does not cancel if the refund changed since the user saw it', async () => {
    // User saw a 100% rain-check quote, but the forecast has since improved.
    mockWeather({ 18: 20 });
    const res = await cancel({ expectedRefundAmount: 1200 });

    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'REFUND_CHANGED');
    assert.equal(res.body.details.refundAmount, 600);
    assert.equal(updateCall.mock.callCount(), 0);
    assert.equal(booking.status, 'confirmed');
  });

  it('refuses to cancel a started slot', async () => {
    booking = makeBooking({ startTime: '09:00' });
    const res = await cancel({ expectedRefundAmount: 600 });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'SLOT_STARTED');
    assert.equal(updateCall.mock.callCount(), 0);
  });

  it("forbids cancelling someone else's booking", async () => {
    const res = await cancel({ expectedRefundAmount: 1200 }, booking._id, otherToken);
    assert.equal(res.status, 403);
    assert.equal(updateCall.mock.callCount(), 0);
  });

  it('refunds only once when cancel is clicked twice at the same time', async () => {
    booking = makeBooking({ date: '2026-12-20' }); // far ahead → 100%, no weather call
    const [a, b] = await Promise.all([
      cancel({ expectedRefundAmount: 1200 }),
      cancel({ expectedRefundAmount: 1200 }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    assert.equal([a, b].find((r) => r.status === 409).body.code, 'BOOKING_NOT_ACTIVE');
  });
});

describe('GET /bookings', () => {
  it("lists only the logged-in user's bookings", async () => {
    let filterUsed;
    mock.method(Booking, 'find', (filter) => {
      filterUsed = filter;
      return { sort: async () => [booking] };
    });
    const res = await request(app).get('/api/v1/bookings').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(filterUsed.user, String(userId));
  });
});
