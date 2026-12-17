// Facebook Page promotion tests. No real DB, no real Facebook or weather API, fixed clock.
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
process.env.PROMOTION_LINK = 'https://turf.example/turfs/:id';
process.env.PROMOTION_COOLDOWN_MINUTES = '30';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { Promotion } = await import('../src/models/promotion.model.js');
const { signToken } = await import('../src/utils/jwt.js');
const { clearWeatherCache } = await import('../src/services/weather.service.js');
const { addDays } = await import('../src/utils/time.js');

mongoose.set('bufferCommands', false);

// "Now" is 2026-12-14 10:00 in Asia/Kolkata.
const NOW = Date.parse('2026-12-14T04:30:00Z');
const TODAY = '2026-12-14';
const TOMORROW = '2026-12-15';

const ownerId = new mongoose.Types.ObjectId();
const ownerToken = signToken({ _id: ownerId, role: 'owner' });
const otherToken = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });

const turf = Turf.hydrate({
  _id: new mongoose.Types.ObjectId(),
  owner: ownerId,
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

const RAIN = { '06': 10, '07': 20, '08': 35, '09': 75, '10': 0, '11': 5 };
const POST_ID = 'PAGE123_999';
const PERMALINK = 'https://www.facebook.com/PAGE123/posts/999';

// --- mocks -------------------------------------------------------------------

function openMeteoBody(url) {
  const q = new URL(url).searchParams;
  const time = [];
  const precipitation_probability = [];
  for (let d = q.get('start_date'); d <= q.get('end_date'); d = addDays(d, 1)) {
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      time.push(`${d}T${hh}:00`);
      precipitation_probability.push(RAIN[hh] ?? 5);
    }
  }
  return { hourly: { time, precipitation_probability } };
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

/**
 * Routes fetch: Open-Meteo gets weather; graph.facebook.com goes to `graph(url, init)`.
 * Returns the mock so tests can inspect Graph calls.
 */
function mockFetch(graph = defaultGraph) {
  return mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'graph.facebook.com') return graph(u, init);
    if (u.hostname === 'api.open-meteo.com') return json(200, openMeteoBody(url));
    throw new Error(`Unexpected network call in test: ${url}`);
  });
}

function defaultGraph(u, init) {
  if (init.method === 'POST' && u.pathname === '/v25.0/PAGE123/feed') return json(200, { id: POST_ID });
  if (init.method === 'GET' && u.pathname === `/v25.0/${POST_ID}`) return json(200, { id: POST_ID, permalink_url: PERMALINK });
  return json(400, { error: { message: `unmocked ${init.method} ${u.pathname}`, code: 100 } });
}

const graphCalls = (fetchMock) =>
  fetchMock.mock.calls
    .map((c) => ({ url: new URL(c.arguments[0]), init: c.arguments[1] ?? {} }))
    .filter((c) => c.url.hostname === 'graph.facebook.com');

function mockBookedSlots(startTimes = []) {
  mock.method(Booking, 'find', () => ({ select: async () => startTimes.map((startTime) => ({ startTime })) }));
}

function mockRecentPromotion(doc = null) {
  return mock.method(Promotion, 'findOne', () => ({ select: async () => doc }));
}

function mockPromotionCreate() {
  return mock.method(Promotion, 'create', async (data) => {
    const doc = new Promotion(data);
    await doc.validate();
    return doc;
  });
}

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  clearWeatherCache();
  mock.method(Turf, 'findById', async (id) => (String(id) === String(turf._id) ? turf : null));
  mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected real network call in test: ${url}`);
  });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const promoteUrl = `/api/v1/turfs/${turf._id}/promote`;
const listUrl = `/api/v1/turfs/${turf._id}/promotions`;
const promote = (body, token = ownerToken) =>
  request(app).post(promoteUrl).set('Authorization', `Bearer ${token}`).send(body);

// --- POST /promote -----------------------------------------------------------

describe('POST /turfs/:id/promote', () => {
  it('dryRun returns the post text for the free slots without calling Facebook', async () => {
    const fetchMock = mockFetch();
    mockBookedSlots(['07:00']);

    const res = await promote({ date: TOMORROW, dryRun: true });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.dryRun, true);
    assert.deepEqual(
      res.body.data.freeSlots.map((s) => [s.startTime, s.rainChance]),
      [['06:00', 10], ['08:00', 35], ['09:00', 75], ['10:00', 0], ['11:00', 5]]
    );
    const { message } = res.body.data;
    assert.match(message, /Green Field Arena, Pune: 5 free slots tomorrow \(Tue, 15 Dec\)/);
    assert.match(message, /09:00–10:00 · 🌧️ 75% rain/);
    assert.match(message, /full refund/); // a slot is above the rain threshold
    assert.match(message, new RegExp(`Book now 👉 https://turf.example/turfs/${turf._id}`));
    assert.doesNotMatch(message, /07:00–08:00/); // booked
    assert.equal(graphCalls(fetchMock).length, 0);
  });

  it('lists every free slot in the post, however many (Facebook adds its own "See more")', async () => {
    mockFetch();
    mockBookedSlots();
    // A long day: 06:00 to 23:00 is 17 hourly slots.
    mock.method(Turf, 'findById', async () => Turf.hydrate({ ...turf.toObject(), closingTime: '23:00' }));

    const res = await promote({ date: TOMORROW, dryRun: true });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { message, freeSlots } = res.body.data;
    assert.equal(freeSlots.length, 17);
    assert.equal(message.match(/^🕒 /gmu).length, 17);
    assert.match(message, /🕒 22:00–23:00/); // the last slot of the day is there too
    assert.doesNotMatch(message, /more/i);
  });

  it('defaults to today and leaves out slots that have already started', async () => {
    mockFetch();
    mockBookedSlots();
    const res = await promote({ dryRun: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.freeSlots.map((s) => s.startTime), ['11:00']);
    assert.match(res.body.data.message, /1 free slot today/);
  });

  it('publishes to the Facebook Page and saves the promotion', async () => {
    const fetchMock = mockFetch();
    mockBookedSlots();
    mockRecentPromotion(null);
    const create = mockPromotionCreate();

    const res = await promote({ date: TOMORROW });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    const [post] = graphCalls(fetchMock);
    assert.equal(post.init.method, 'POST');
    assert.equal(post.url.pathname, '/v25.0/PAGE123/feed');
    // Token travels in the header, never in the URL (URLs end up in logs).
    assert.equal(post.init.headers.Authorization, 'Bearer test-page-token');
    assert.equal(post.url.searchParams.has('access_token'), false);
    const body = new URLSearchParams(post.init.body);
    assert.match(body.get('message'), /6 free slots tomorrow/);
    assert.equal(body.get('link'), `https://turf.example/turfs/${turf._id}`);

    assert.equal(create.mock.callCount(), 1);
    assert.equal(res.body.data.facebook.postId, POST_ID);
    assert.equal(res.body.data.facebook.permalinkUrl, PERMALINK);
    assert.equal(res.body.data.slots.length, 6);
  });

  it('refuses to post the same date twice within the cooldown, unless forced', async () => {
    const fetchMock = mockFetch();
    mockBookedSlots();
    mockRecentPromotion({ _id: 'p1', createdAt: new Date(NOW - 5 * 60_000), facebook: { permalinkUrl: PERMALINK } });
    mockPromotionCreate();

    const blocked = await promote({ date: TOMORROW });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'ALREADY_PROMOTED');
    assert.equal(blocked.body.details.permalinkUrl, PERMALINK);
    assert.equal(graphCalls(fetchMock).length, 0);

    const forced = await promote({ date: TOMORROW, force: true });
    assert.equal(forced.status, 201);
  });

  it('returns 409 when every slot is taken', async () => {
    mockFetch();
    mockBookedSlots(['06:00', '07:00', '08:00', '09:00', '10:00', '11:00']);
    const res = await promote({ date: TOMORROW });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'NO_FREE_SLOTS');
  });

  it('only lets the turf owner promote', async () => {
    const fetchMock = mockFetch();
    const res = await promote({ date: TOMORROW }, otherToken);
    assert.equal(res.status, 403);
    assert.equal(graphCalls(fetchMock).length, 0);

    const anon = await request(app).post(promoteUrl).send({});
    assert.equal(anon.status, 401);
  });

  it('rejects dates in the past or more than 6 days ahead', async () => {
    mockFetch();
    for (const date of [addDays(TODAY, -1), addDays(TODAY, 7), 'not-a-date']) {
      const res = await promote({ date, dryRun: true });
      assert.equal(res.status, 400, date);
    }
  });

  it('reports an expired Facebook token clearly and saves nothing', async () => {
    mockFetch(() =>
      json(400, { error: { message: 'Error validating access token', type: 'OAuthException', code: 190, fbtrace_id: 'T1' } })
    );
    mockBookedSlots();
    mockRecentPromotion(null);
    const create = mockPromotionCreate();

    const res = await promote({ date: TOMORROW });

    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'META_AUTH_ERROR');
    assert.equal(res.body.details.fbtraceId, 'T1');
    assert.doesNotMatch(JSON.stringify(res.body), /test-page-token/);
    assert.equal(create.mock.callCount(), 0);
  });

  it('maps Facebook rate limiting to 429', async () => {
    mockFetch(() => json(400, { error: { message: 'Application request limit reached', code: 4 } }));
    mockBookedSlots();
    mockRecentPromotion(null);
    const res = await promote({ date: TOMORROW });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'META_RATE_LIMITED');
  });

  it('still succeeds when the permalink lookup fails after publishing', async () => {
    mockFetch((u, init) =>
      init.method === 'POST' ? json(200, { id: POST_ID }) : json(500, { error: { message: 'temporary', code: 2 } })
    );
    mockBookedSlots();
    mockRecentPromotion(null);
    mockPromotionCreate();
    const res = await promote({ date: TOMORROW });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.facebook.postId, POST_ID);
    assert.equal(res.body.data.facebook.permalinkUrl, null);
  });
});

// --- GET /promotions ---------------------------------------------------------

describe('GET /turfs/:id/promotions', () => {
  const saved = [
    { _id: 'a', turf: turf._id, date: TOMORROW, facebook: { postId: 'PAGE123_1', permalinkUrl: 'https://fb/1' } },
    { _id: 'b', turf: turf._id, date: TODAY, facebook: { postId: 'PAGE123_2', permalinkUrl: 'https://fb/2' } },
  ];

  function mockSaved(list = saved) {
    mock.method(Promotion, 'find', () => ({ sort: () => ({ limit: () => ({ lean: async () => list }) }) }));
  }

  const statsBody = (id, r, c, s, v) => ({
    id,
    permalink_url: `https://fb/${id}`,
    reactions: { data: [], summary: { total_count: r } },
    comments: { data: [], summary: { total_count: c } },
    ...(s && { shares: { count: s } }),
    insights: { data: [{ name: 'post_media_view', values: [{ value: v }] }] },
  });

  it('adds live engagement from Facebook to each post, with totals', async () => {
    const fetchMock = mockFetch((u) => {
      if (u.pathname === '/v25.0/PAGE123_1') return json(200, statsBody('PAGE123_1', 4, 2, 1, 120));
      if (u.pathname === '/v25.0/PAGE123_2') return json(200, statsBody('PAGE123_2', 1, 0, 0, 30));
      return json(404, { error: { message: 'nope', code: 100 } });
    });
    mockSaved();

    const res = await request(app).get(listUrl).set('Authorization', `Bearer ${ownerToken}`);

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data[0].stats, { permalinkUrl: 'https://fb/PAGE123_1', reactions: 4, comments: 2, shares: 1, views: 120 });
    assert.deepEqual(res.body.totals, { reactions: 5, comments: 2, shares: 1, views: 150 });
    assert.equal(res.body.warning, undefined);
    assert.match(graphCalls(fetchMock)[0].url.searchParams.get('fields'), /insights\.metric\(post_media_view\)/);
  });

  it('still lists posts when Facebook fails for some of them', async () => {
    mockFetch((u) =>
      u.pathname === '/v25.0/PAGE123_1'
        ? json(200, statsBody('PAGE123_1', 3, 1, 0, 10))
        : json(500, { error: { message: 'Service temporarily unavailable', code: 2 } })
    );
    mockSaved();

    const res = await request(app).get(listUrl).set('Authorization', `Bearer ${ownerToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[1].stats, null);
    assert.equal(res.body.data[1].statsError, 'META_API_ERROR');
    assert.deepEqual(res.body.totals, { reactions: 3, comments: 1, shares: 0, views: 10 });
    assert.match(res.body.warning, /1 of 2/);
  });

  it('is only visible to the turf owner', async () => {
    mockFetch();
    const res = await request(app).get(listUrl).set('Authorization', `Bearer ${otherToken}`);
    assert.equal(res.status, 403);
  });
});
