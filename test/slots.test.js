// Slot weather + booking tests. No real DB, no real weather API, fixed clock.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.WEATHERAPI_KEY = ''; // Open-Meteo only here; WeatherAPI has its own tests
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.WEATHER_TIMEOUT_MS = '150';
process.env.RAIN_WARNING_THRESHOLD = '60';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { signToken } = await import('../src/utils/jwt.js');
const { clearWeatherCache, getHourlyRainChance } = await import('../src/services/weather.service.js');
const { addDays } = await import('../src/utils/time.js');

mongoose.set('bufferCommands', false);

// "Now" is 2026-12-14 10:00 in Asia/Kolkata (04:30 UTC).
const NOW = Date.parse('2026-12-14T04:30:00Z');
const TODAY = '2026-12-14';
const TOMORROW = '2026-12-15';

const userId = new mongoose.Types.ObjectId();
const token = signToken({ _id: userId, role: 'user' });

const turf = Turf.hydrate({
  _id: new mongoose.Types.ObjectId(),
  owner: new mongoose.Types.ObjectId(),
  name: 'Green Field Arena',
  sports: ['football'],
  address: '12 MG Road, Pune',
  city: 'Pune',
  location: { type: 'Point', coordinates: [73.8567, 18.5204] },
  pricePerHour: 1200,
  openingTime: '06:00',
  closingTime: '12:00', // slots 06..11
  isActive: true,
});

// Rain % for hours 06..11
const RAIN = { '06': 10, '07': 20, '08': 60, '09': 61, '10': 90, '11': 0 };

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

function mockWeather(rain = RAIN) {
  return mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    status: 200,
    json: async () => openMeteoBody(url, (hh) => rain[hh]),
  }));
}

function mockWeatherDown(status = 503) {
  return mock.method(globalThis, 'fetch', async () => ({ ok: false, status, json: async () => ({}) }));
}

function mockWeatherHanging() {
  // Never responds; only settles when the caller's timeout aborts it.
  return mock.method(
    globalThis,
    'fetch',
    (url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  );
}

function mockBookedSlots(startTimes = []) {
  return mock.method(Booking, 'find', () => ({
    select: async () => startTimes.map((startTime) => ({ startTime })),
  }));
}

function mockBookingSave() {
  return mock.method(Booking.prototype, 'save', async function () {
    await this.validate();
    return this;
  });
}

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  clearWeatherCache();
  mock.method(Turf, 'findById', async (id) => (String(id) === String(turf._id) ? turf : null));
  mock.method(Booking, 'exists', async () => null);
  mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected real network call in test: ${url}`);
  });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const slotsUrl = (date) => `/api/v1/turfs/${turf._id}/slots${date ? `?date=${date}` : ''}`;
const bookUrl = `/api/v1/turfs/${turf._id}/bookings`;
const bySlot = (slots) => Object.fromEntries(slots.map((s) => [s.startTime, s]));

// --- slots -------------------------------------------------------------------

describe('GET /turfs/:id/slots', () => {
  it("shows each slot's chance of rain and warns above 60%", async () => {
    const fetchMock = mockWeather();
    mockBookedSlots(['07:00']);

    const res = await request(app).get(slotsUrl(TOMORROW));
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const { data } = res.body;
    assert.equal(data.date, TOMORROW);
    assert.deepEqual(data.weather, { available: true, source: 'open-meteo' });
    assert.equal(data.slots.length, 6);

    const s = bySlot(data.slots);
    assert.deepEqual(s['06:00'], {
      startTime: '06:00',
      endTime: '07:00',
      status: 'free',
      available: true,
      price: 1200,
      rainChance: 10,
      rainWarning: false,
    });
    assert.equal(s['07:00'].status, 'booked');
    assert.equal(s['07:00'].available, false);
    assert.equal(s['08:00'].rainWarning, false); // exactly 60% → no warning
    assert.equal(s['09:00'].rainWarning, true); // 61%
    assert.equal(s['10:00'].rainChance, 90);

    const q = new URL(fetchMock.mock.calls[0].arguments[0]).searchParams;
    assert.equal(q.get('latitude'), '18.52'); // rounded to the shared ~1 km area
    assert.equal(q.get('longitude'), '73.86');
    assert.equal(q.get('hourly'), 'precipitation_probability');
    assert.equal(q.get('timezone'), 'Asia/Kolkata');
    // One call fetches the whole 16-day window, not just the requested date.
    assert.equal(q.get('start_date'), TODAY);
    assert.equal(q.get('end_date'), '2026-12-29');
  });

  it('defaults to today and marks started slots as past', async () => {
    mockWeather();
    mockBookedSlots();
    const res = await request(app).get(slotsUrl());
    const s = bySlot(res.body.data.slots);
    assert.equal(res.body.data.date, TODAY);
    for (const t of ['06:00', '07:00', '08:00', '09:00', '10:00']) assert.equal(s[t].status, 'past');
    assert.equal(s['11:00'].status, 'free');
  });

  it('still returns slots when the weather API is down', async () => {
    mockWeatherDown(500);
    mockBookedSlots();
    const res = await request(app).get(slotsUrl(TOMORROW));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.weather, { available: false, reason: 'http_500' });
    for (const slot of res.body.data.slots) {
      assert.equal(slot.rainChance, null);
      assert.equal(slot.rainWarning, false);
      assert.equal(slot.available, true);
    }
  });

  it('gives up on a slow weather API quickly and still returns slots', async () => {
    mockWeatherHanging();
    mockBookedSlots();
    const started = performance.now();
    const res = await request(app).get(slotsUrl(TOMORROW));
    const elapsed = performance.now() - started;

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.weather, { available: false, reason: 'timeout' });
    assert.equal(res.body.data.slots.length, 6);
    assert.ok(elapsed < 1500, `took ${elapsed}ms`);
  });

  it('does not call the weather API for dates beyond the forecast range', async () => {
    const fetchMock = mockWeather();
    mockBookedSlots();
    const res = await request(app).get(slotsUrl('2027-01-30'));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.weather, { available: false, reason: 'outside_forecast_range' });
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it('caches the forecast between requests', async () => {
    const fetchMock = mockWeather();
    mockBookedSlots();
    await request(app).get(slotsUrl(TOMORROW));
    await request(app).get(slotsUrl(TOMORROW));
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  it('rejects an invalid date', async () => {
    const res = await request(app).get(slotsUrl('2026-02-30'));
    assert.equal(res.status, 400);
  });

  it('returns 404 for an unknown turf', async () => {
    const res = await request(app).get(`/api/v1/turfs/${new mongoose.Types.ObjectId()}/slots`);
    assert.equal(res.status, 404);
  });
});

// --- booking -----------------------------------------------------------------

describe('POST /turfs/:id/bookings', () => {
  const book = (body) => request(app).post(bookUrl).set('Authorization', `Bearer ${token}`).send(body);

  it('requires authentication', async () => {
    const res = await request(app).post(bookUrl).send({ date: TOMORROW, startTime: '06:00' });
    assert.equal(res.status, 401);
  });

  it('books a low-rain slot and stores the forecast snapshot', async () => {
    mockWeather();
    const save = mockBookingSave();
    const res = await book({ date: TOMORROW, startTime: '06:00' });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(save.mock.callCount(), 1);
    const b = res.body.data;
    assert.equal(b.user, String(userId));
    assert.equal(b.turf, String(turf._id));
    assert.equal(b.endTime, '07:00');
    assert.equal(b.amount, 1200);
    assert.equal(b.status, 'confirmed');
    assert.equal(b.weatherAtBooking.available, true);
    assert.equal(b.weatherAtBooking.rainChance, 10);
    assert.equal(b.rainRiskAcknowledged, false);
    assert.equal(res.body.warning, undefined);
  });

  it('warns instead of booking when rain chance is above 60%', async () => {
    mockWeather();
    const save = mockBookingSave();
    const res = await book({ date: TOMORROW, startTime: '10:00' });

    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'RAIN_RISK_UNACKNOWLEDGED');
    assert.deepEqual(res.body.details, { rainChance: 90, threshold: 60 });
    assert.match(res.body.message, /90% chance of rain/);
    assert.equal(save.mock.callCount(), 0);
  });

  it('books a rainy slot once the user acknowledges the risk', async () => {
    mockWeather();
    mockBookingSave();
    const res = await book({ date: TOMORROW, startTime: '10:00', acknowledgeRainRisk: true });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.weatherAtBooking.rainChance, 90);
    assert.equal(res.body.data.rainRiskAcknowledged, true);
  });

  it('does not treat a truthy string as acknowledgement', async () => {
    mockWeather();
    mockBookingSave();
    const res = await book({ date: TOMORROW, startTime: '10:00', acknowledgeRainRisk: 'yes' });
    assert.equal(res.status, 409);
  });

  it('still books when the weather API is down', async () => {
    mockWeatherDown();
    const save = mockBookingSave();
    const res = await book({ date: TOMORROW, startTime: '10:00' });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(save.mock.callCount(), 1);
    assert.equal(res.body.data.weatherAtBooking.available, false);
    assert.equal(res.body.data.weatherAtBooking.rainChance, null);
    assert.match(res.body.warning, /Weather forecast unavailable/);
  });

  it('still books, quickly, when the weather API is slow', async () => {
    mockWeatherHanging();
    mockBookingSave();
    const started = performance.now();
    const res = await book({ date: TOMORROW, startTime: '10:00' });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.weather, { available: false, reason: 'timeout' });
    assert.ok(performance.now() - started < 1500);
  });

  it('rejects an already booked slot', async () => {
    mock.method(Booking, 'exists', async () => ({ _id: new mongoose.Types.ObjectId() }));
    const fetchMock = mockWeather();
    const res = await book({ date: TOMORROW, startTime: '06:00' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'SLOT_TAKEN');
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it('returns 409 when another request wins the slot at save time', async () => {
    mockWeather();
    mock.method(Booking.prototype, 'save', async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    });
    const res = await book({ date: TOMORROW, startTime: '06:00' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'SLOT_TAKEN');
  });

  it('rejects times that are not a slot of this turf', async () => {
    for (const startTime of ['06:30', '12:00', '05:00']) {
      const res = await book({ date: TOMORROW, startTime });
      assert.equal(res.status, 400, startTime);
    }
  });

  it('rejects past slots', async () => {
    const res = await book({ date: TODAY, startTime: '09:00' });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /past/);
  });

  it('rejects bad input', async () => {
    assert.equal((await book({ date: 'tomorrow', startTime: '06:00' })).status, 400);
    assert.equal((await book({ date: TOMORROW, startTime: '6am' })).status, 400);
  });
});

// --- double booking ----------------------------------------------------------

describe('double-booking protection', () => {
  // Simulates MongoDB's unique index in memory: the first insert for a slot wins,
  // later ones fail with E11000, exactly as the real index would.
  function mockSlotStore() {
    const store = new Map();
    const keyOf = (b) => `${b.turf}|${b.date}|${b.startTime}`;
    // Every request passes the app-level "already booked?" check, as happens in a real race.
    mock.method(Booking, 'exists', async () => null);
    mock.method(Booking.prototype, 'save', async function () {
      await this.validate();
      await new Promise((r) => setImmediate(r)); // let concurrent requests interleave
      if (store.has(keyOf(this))) {
        throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
      }
      store.set(keyOf(this), this);
      return this;
    });
    mock.method(Booking, 'find', (filter) => ({
      select: async () =>
        [...store.values()].filter((b) => String(b.turf) === String(filter.turf) && b.date === filter.date),
    }));
    return store;
  }

  it('lets exactly one of many simultaneous requests book the same slot', async () => {
    mockWeather();
    const store = mockSlotStore();

    const users = Array.from({ length: 10 }, () => new mongoose.Types.ObjectId());
    const responses = await Promise.all(
      users.map((id) =>
        request(app)
          .post(bookUrl)
          .set('Authorization', `Bearer ${signToken({ _id: id, role: 'user' })}`)
          .send({ date: TOMORROW, startTime: '06:00' })
      )
    );

    const won = responses.filter((r) => r.status === 201);
    const lost = responses.filter((r) => r.status === 409);
    assert.equal(won.length, 1);
    assert.equal(lost.length, 9);
    for (const r of lost) assert.equal(r.body.code, 'SLOT_TAKEN');
    assert.equal(store.size, 1);

    // Everyone now sees the slot as booked.
    const slots = bySlot((await request(app).get(slotsUrl(TOMORROW))).body.data.slots);
    assert.equal(slots['06:00'].status, 'booked');
    assert.equal(slots['07:00'].status, 'free');
  });

  it('allows simultaneous bookings of different slots', async () => {
    mockWeather();
    const store = mockSlotStore();
    const responses = await Promise.all(
      ['06:00', '07:00', '11:00'].map((startTime) => book({ date: TOMORROW, startTime }))
    );
    assert.deepEqual(responses.map((r) => r.status), [201, 201, 201]);
    assert.equal(store.size, 3);
  });

  it('declares a unique index on turf + date + startTime for active bookings only', () => {
    const [fields, options] = Booking.schema
      .indexes()
      .find(([f]) => f.turf === 1 && f.date === 1 && f.startTime === 1);
    assert.deepEqual(fields, { turf: 1, date: 1, startTime: 1 });
    assert.equal(options.unique, true);
    // Cancelled/completed bookings are outside the index, so a cancelled slot can be rebooked.
    assert.deepEqual(options.partialFilterExpression, { status: { $in: ['pending', 'confirmed'] } });
  });

  const book = (body) => request(app).post(bookUrl).set('Authorization', `Bearer ${token}`).send(body);
});

// --- rate limiting / call reduction --------------------------------------------

describe('weather call reduction and rate limiting', () => {
  const PUNE = { lat: 18.5204, lng: 73.8567 };

  it('serves every date in the window from a single call', async () => {
    const fetchMock = mockWeather();
    for (const date of [TODAY, TOMORROW, '2026-12-20', '2026-12-29']) {
      const w = await getHourlyRainChance({ ...PUNE, date });
      assert.equal(w.available, true, date);
    }
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  it('shares one forecast between turfs ~1 km apart, but not across a city', async () => {
    const fetchMock = mockWeather();
    await getHourlyRainChance({ lat: 18.5204, lng: 73.8567, date: TOMORROW });
    await getHourlyRainChance({ lat: 18.5221, lng: 73.8589, date: TOMORROW }); // same 0.01° cell
    assert.equal(fetchMock.mock.callCount(), 1);
    await getHourlyRainChance({ lat: 18.559, lng: 73.7868, date: TOMORROW }); // Baner, ~8 km away
    assert.equal(fetchMock.mock.callCount(), 2);
  });

  it('merges concurrent requests for the same area into one call', async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    const fetchMock = mock.method(globalThis, 'fetch', async (url) => {
      await gate;
      return { ok: true, status: 200, json: async () => openMeteoBody(url, (hh) => RAIN[hh]) };
    });
    const pending = Array.from({ length: 5 }, () => getHourlyRainChance({ ...PUNE, date: TOMORROW }));
    release();
    const results = await Promise.all(pending);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.ok(results.every((r) => r.available && r.byHour['10'] === 90));
  });

  it('after HTTP 429, stops calling for Retry-After seconds, then tries again', async () => {
    const limited = mock.method(globalThis, 'fetch', async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '120' }),
      json: async () => ({ error: true, reason: 'Daily API request limit exceeded' }),
    }));
    assert.deepEqual(await getHourlyRainChance({ ...PUNE, date: TOMORROW }), { available: false, reason: 'http_429' });
    // A different area (no cache entry) still makes no call while paused.
    const other = await getHourlyRainChance({ lat: 19.13, lng: 72.83, date: TOMORROW });
    assert.deepEqual(other, { available: false, reason: 'http_429' });
    assert.equal(limited.mock.callCount(), 1);

    mock.timers.tick(121_000);
    limited.mock.restore();
    const fetchMock = mockWeather();
    const w = await getHourlyRainChance({ lat: 19.13, lng: 72.83, date: TOMORROW });
    assert.equal(w.available, true);
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  it('uses the default backoff when 429 has no Retry-After header', async () => {
    const limited = mock.method(globalThis, 'fetch', async () => ({
      ok: false,
      status: 429,
      headers: new Headers(),
      json: async () => ({}),
    }));
    await getHourlyRainChance({ ...PUNE, date: TOMORROW });
    mock.timers.tick(9 * 60_000); // default backoff is 10 minutes
    await getHourlyRainChance({ lat: 19.13, lng: 72.83, date: TOMORROW });
    assert.equal(limited.mock.callCount(), 1);
  });

  it('slots and bookings still work while rate limited', async () => {
    mock.method(globalThis, 'fetch', async () => ({
      ok: false,
      status: 429,
      headers: new Headers(),
      json: async () => ({}),
    }));
    mockBookedSlots();
    const slots = await request(app).get(slotsUrl(TOMORROW));
    assert.equal(slots.status, 200);
    assert.deepEqual(slots.body.data.weather, { available: false, reason: 'http_429' });

    mockBookingSave();
    const booked = await request(app)
      .post(bookUrl)
      .set('Authorization', `Bearer ${token}`)
      .send({ date: TOMORROW, startTime: '10:00' });
    assert.equal(booked.status, 201);
  });
});
