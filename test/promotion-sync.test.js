// Keeping Facebook posts in step with bookings. No real DB, Facebook or weather API, fixed clock.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.WEATHERAPI_KEY = '';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.RAIN_WARNING_THRESHOLD = '60';
process.env.META_PAGE_ID = 'PAGE123';
process.env.META_PAGE_TOKEN = 'test-page-token';
process.env.META_GRAPH_VERSION = 'v25.0';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { Promotion } = await import('../src/models/promotion.model.js');
const { signToken } = await import('../src/utils/jwt.js');
const { clearWeatherCache } = await import('../src/services/weather.service.js');
const { addDays } = await import('../src/utils/time.js');
const { buildPromotionMessage } = await import('../src/services/promotion.service.js');
const { syncPromotionsFor, promotionSyncsIdle } = await import('../src/services/promotionSync.service.js');

mongoose.set('bufferCommands', false);

// "Now" is 2026-12-14 10:00 in Asia/Kolkata.
const NOW = Date.parse('2026-12-14T04:30:00Z');
const TODAY = '2026-12-14';
const TOMORROW = '2026-12-15';
const POST_ID = 'PAGE123_777';

const turf = Turf.hydrate({
  _id: new mongoose.Types.ObjectId(),
  owner: new mongoose.Types.ObjectId(),
  name: 'Green Field Arena',
  sports: ['football'],
  address: 'Koregaon Park, Pune',
  city: 'Pune',
  location: { type: 'Point', coordinates: [73.894, 18.536] },
  pricePerHour: 1200,
  openingTime: '06:00',
  closingTime: '12:00', // slots 06..11
  isActive: true,
});

const ALL_SLOTS = ['06', '07', '08', '09', '10', '11'].map((h) => ({
  startTime: `${h}:00`,
  endTime: `${String(Number(h) + 1).padStart(2, '0')}:00`,
  rainChance: 5,
}));

// --- mocks -------------------------------------------------------------------

function openMeteoBody(url) {
  const q = new URL(url).searchParams;
  const time = [];
  const precipitation_probability = [];
  for (let d = q.get('start_date'); d <= q.get('end_date'); d = addDays(d, 1)) {
    for (let h = 0; h < 24; h++) {
      time.push(`${d}T${String(h).padStart(2, '0')}:00`);
      precipitation_probability.push(5);
    }
  }
  return { hourly: { time, precipitation_probability } };
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

/** Weather answers normally; Facebook edits go to `onEdit` (default: success). */
function mockFetch(onEdit = () => json(200, { success: true })) {
  return mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.open-meteo.com') return json(200, openMeteoBody(url));
    if (u.hostname === 'graph.facebook.com') return onEdit(u, init);
    throw new Error(`Unexpected network call in test: ${url}`);
  });
}

const edits = (fetchMock) =>
  fetchMock.mock.calls
    .filter((c) => new URL(c.arguments[0]).hostname === 'graph.facebook.com')
    .map((c) => ({ path: new URL(c.arguments[0]).pathname, message: new URLSearchParams(c.arguments[1].body).get('message') }));

let bookedNow = []; // start times booked right now (what Booking.find returns)
function mockBookings() {
  mock.method(Booking, 'find', () => ({ select: async () => bookedNow.map((startTime) => ({ startTime })) }));
}

/** A saved promotion as it was first posted (all `postedSlots` free). */
function savedPromotion({ date = TOMORROW, postedSlots = ALL_SLOTS } = {}) {
  return Promotion.hydrate({
    _id: new mongoose.Types.ObjectId(),
    turf: turf._id,
    createdBy: turf.owner,
    date,
    slots: postedSlots,
    message: buildPromotionMessage({ turf, date, slots: postedSlots, today: TODAY, link: 'https://turf.example' }),
    link: 'https://turf.example',
    soldOut: false,
    facebook: { postId: POST_ID, permalinkUrl: 'https://fb/777' },
  });
}

function mockPromotions(list) {
  const find = mock.method(Promotion, 'find', () => ({ sort: () => ({ limit: async () => list }) }));
  const save = mock.method(Promotion.prototype, 'save', async function () {
    return this;
  });
  return { find, save };
}

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  clearWeatherCache();
  bookedNow = [];
  mock.method(Turf, 'findById', async (id) => (String(id) === String(turf._id) ? turf : null));
  mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected real network call in test: ${url}`);
  });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

// --- message ---------------------------------------------------------------------

describe('post text with booked slots', () => {
  it('keeps booked slots listed and counts what is still free', () => {
    const slots = ALL_SLOTS.map((s) => ({ ...s, booked: s.startTime === '07:00' }));
    const message = buildPromotionMessage({ turf, date: TOMORROW, slots, today: TODAY, link: 'https://x' });
    assert.match(message, /Green Field Arena, Pune: 5 of 6 slots still free tomorrow/);
    assert.match(message, /🕒 07:00–08:00 · ❌ Booked/);
    assert.match(message, /🕒 08:00–09:00 · ☀️ 5% rain/);
    assert.match(message, /Book now 👉 https:\/\/x/);
  });

  it('says SOLD OUT when every slot is booked', () => {
    const slots = ALL_SLOTS.map((s) => ({ ...s, booked: true }));
    const message = buildPromotionMessage({ turf, date: TOMORROW, slots, today: TODAY, link: 'https://x' });
    assert.match(message, /^✅ SOLD OUT: Green Field Arena, Pune is fully booked tomorrow/);
    assert.match(message, /See other days 👉 https:\/\/x/);
    assert.doesNotMatch(message, /Book now/);
  });
});

// --- sync --------------------------------------------------------------------------

describe('syncPromotionsFor', () => {
  it('edits the post when a listed slot gets booked, and records the new text', async () => {
    const fetchMock = mockFetch();
    const promotion = savedPromotion();
    const { save } = mockPromotions([promotion]);
    bookedNow = ['07:00'];
    mockBookings();

    await syncPromotionsFor(turf._id, TOMORROW);

    const [edit] = edits(fetchMock);
    assert.equal(edit.path, `/v25.0/${POST_ID}`);
    assert.match(edit.message, /5 of 6 slots still free/);
    assert.match(edit.message, /07:00–08:00 · ❌ Booked/);
    assert.match(edit.message, /🔄 Updated 10:00 am/i);
    // Stored text has no "Updated" line, so the next sync can tell whether anything changed.
    assert.doesNotMatch(promotion.message, /Updated/);
    assert.match(promotion.message, /❌ Booked/);
    assert.equal(promotion.soldOut, false);
    assert.ok(promotion.facebook.lastEditedAt instanceof Date);
    assert.equal(save.mock.callCount(), 1);
  });

  it('marks the post SOLD OUT when the last slot goes', async () => {
    const fetchMock = mockFetch();
    const promotion = savedPromotion();
    mockPromotions([promotion]);
    bookedNow = ALL_SLOTS.map((s) => s.startTime);
    mockBookings();

    await syncPromotionsFor(turf._id, TOMORROW);

    assert.match(edits(fetchMock)[0].message, /SOLD OUT/);
    assert.equal(promotion.soldOut, true);
  });

  it('shows a cancelled slot as free again, even one that was booked when posting', async () => {
    const fetchMock = mockFetch();
    // Posted while 07:00 was booked, so the post only listed 5 slots.
    const promotion = savedPromotion({ postedSlots: ALL_SLOTS.filter((s) => s.startTime !== '07:00') });
    mockPromotions([promotion]);
    bookedNow = []; // 07:00 was cancelled
    mockBookings();

    await syncPromotionsFor(turf._id, TOMORROW);

    const [edit] = edits(fetchMock);
    assert.match(edit.message, /6 free slots tomorrow/);
    assert.match(edit.message, /🕒 07:00–08:00 · ☀️ 5% rain/);
  });

  it('does not edit the post when nothing changed', async () => {
    const fetchMock = mockFetch();
    const { save } = mockPromotions([savedPromotion()]);
    mockBookings(); // still all free

    await syncPromotionsFor(turf._id, TOMORROW);

    assert.equal(edits(fetchMock).length, 0);
    assert.equal(save.mock.callCount(), 0);
  });

  it('does nothing when the day was never promoted', async () => {
    const fetchMock = mockFetch();
    mockPromotions([]);
    const findTurf = mock.method(Turf, 'findById', async () => turf);

    await syncPromotionsFor(turf._id, TOMORROW);

    assert.equal(edits(fetchMock).length, 0);
    assert.equal(findTurf.mock.callCount(), 0);
  });

  it('ignores past days', async () => {
    const { find } = mockPromotions([savedPromotion()]);
    await syncPromotionsFor(turf._id, addDays(TODAY, -1));
    assert.equal(find.mock.callCount(), 0);
  });

  it('never throws when Facebook fails, and keeps the old text so it retries next time', async () => {
    mockFetch(() => json(400, { error: { message: 'Object does not exist', code: 100 } }));
    const promotion = savedPromotion();
    const before = promotion.message;
    const { save } = mockPromotions([promotion]);
    bookedNow = ['07:00'];
    mockBookings();

    await assert.doesNotReject(syncPromotionsFor(turf._id, TOMORROW));
    assert.equal(promotion.message, before);
    assert.equal(save.mock.callCount(), 0);
  });

  it('runs syncs for the same day one after another, so the newest state is posted last', async () => {
    let releaseFirst;
    const firstEditStarted = new Promise((resolve) => {
      const fetchMock = mockFetch(
        () =>
          new Promise((done) => {
            if (!releaseFirst) {
              releaseFirst = () => done(json(200, { success: true }));
              resolve(fetchMock);
            } else done(json(200, { success: true }));
          })
      );
    });
    const promotion = savedPromotion();
    mockPromotions([promotion]);
    mockBookings();

    bookedNow = ['07:00'];
    const first = syncPromotionsFor(turf._id, TOMORROW);
    const fetchMock = await firstEditStarted; // first edit is in flight
    bookedNow = ['07:00', '08:00'];
    const second = syncPromotionsFor(turf._id, TOMORROW);
    await new Promise((r) => setImmediate(r));
    assert.equal(edits(fetchMock).length, 1, 'second sync waits for the first');

    releaseFirst();
    await Promise.all([first, second]);

    const messages = edits(fetchMock).map((e) => e.message);
    assert.equal(messages.length, 2);
    assert.match(messages[0], /5 of 6/);
    assert.match(messages[1], /4 of 6/);
  });
});

// --- triggered by bookings ---------------------------------------------------------

describe('booking a promoted slot', () => {
  it('updates the Facebook post after the booking is saved, without delaying the response', async () => {
    const fetchMock = mockFetch();
    const promotion = savedPromotion();
    mockPromotions([promotion]);
    mock.method(Booking, 'exists', async () => null);
    mock.method(Booking.prototype, 'save', async function () {
      await this.validate();
      bookedNow = [this.startTime];
      return this;
    });
    mockBookings();
    const token = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });

    const res = await request(app)
      .post(`/api/v1/turfs/${turf._id}/bookings`)
      .set('Authorization', `Bearer ${token}`)
      .send({ date: TOMORROW, startTime: '09:00' });
    assert.equal(res.status, 201, JSON.stringify(res.body));

    await promotionSyncsIdle();
    const [edit] = edits(fetchMock);
    assert.match(edit.message, /09:00–10:00 · ❌ Booked/);
    assert.match(edit.message, /5 of 6 slots still free/);
  });
});
