// Share-link preview tests (GET /share/turfs/:id). No real DB or network, fixed clock.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.WEATHERAPI_KEY = '';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.PROMOTION_LINK = 'https://turf.example/turfs/:id';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { buildPreview, escapeHtml } = await import('../src/controllers/share.controller.js');

mongoose.set('bufferCommands', false);

// "Now" is 2026-12-14 10:00 in Asia/Kolkata.
const NOW = Date.parse('2026-12-14T04:30:00Z');
const TODAY = '2026-12-14';
const TOMORROW = '2026-12-15';

const FACEBOOK = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

const turfData = {
  _id: new mongoose.Types.ObjectId(),
  owner: new mongoose.Types.ObjectId(),
  name: 'Green Field Arena',
  sports: ['football', 'cricket'],
  address: 'Koregaon Park, Pune',
  city: 'Pune',
  location: { type: 'Point', coordinates: [73.894, 18.536] },
  pricePerHour: 1200,
  openingTime: '06:00',
  closingTime: '12:00', // slots 06..11
  isActive: true,
};
const turf = Turf.hydrate(turfData);
const shareUrl = (id = turf._id) => `/api/v1/share/turfs/${id}`;
const bookingLink = `https://turf.example/turfs/${turf._id}`;

let fetchMock;
let bookingFind;

function mockBookedSlots(startTimes = []) {
  bookingFind = mock.method(Booking, 'find', () => ({ select: async () => startTimes.map((startTime) => ({ startTime })) }));
}

const ogContent = (html, property) => html.match(new RegExp(`<meta property="${property}" content="([^"]*)">`))?.[1];

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  mock.method(Turf, 'findById', async (id) => (String(id) === String(turf._id) ? turf : null));
  // The preview never needs the network (no weather lookup): any call fails the test.
  fetchMock = mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected network call in test: ${url}`);
  });
  mockBookedSlots();
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe('GET /share/turfs/:id', () => {
  it('gives Facebook a link card with the free slots for the date, without a weather lookup', async () => {
    mockBookedSlots(['07:00']);

    const res = await request(app).get(shareUrl()).query({ date: TOMORROW }).set('User-Agent', FACEBOOK);

    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.equal(ogContent(res.text, 'og:title'), 'Green Field Arena, Pune: 5 free slots tomorrow');
    assert.equal(
      ogContent(res.text, 'og:description'),
      'Football · Cricket · ₹1200/hour · Koregaon Park, Pune. Book now, with a full refund if rain is likely.',
    );
    assert.match(res.text, new RegExp(`location.replace\\("${bookingLink}"\\)`)); // anyone else who lands here moves on
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it('counts only slots that have not started yet today', async () => {
    const res = await request(app).get(shareUrl()).query({ date: TODAY }).set('User-Agent', FACEBOOK);
    assert.equal(ogContent(res.text, 'og:title'), 'Green Field Arena, Pune: 1 free slot today');
  });

  it('says when the day is fully booked', async () => {
    mockBookedSlots(['06:00', '07:00', '08:00', '09:00', '10:00', '11:00']);
    const res = await request(app).get(shareUrl()).query({ date: TOMORROW }).set('User-Agent', FACEBOOK);
    assert.equal(ogContent(res.text, 'og:title'), 'Green Field Arena, Pune: fully booked tomorrow');
    assert.match(ogContent(res.text, 'og:description'), /See other days/);
  });

  for (const [label, date] of [
    ['no date', undefined],
    ['a past date', '2026-12-13'],
    ['a date too far ahead', '2026-12-21'],
    ['a malformed date', '15-12-2026'],
  ]) {
    it(`falls back to a general card for ${label}`, async () => {
      const res = await request(app).get(shareUrl()).query(date ? { date } : {}).set('User-Agent', FACEBOOK);
      assert.equal(res.status, 200);
      assert.equal(ogContent(res.text, 'og:title'), 'Green Field Arena, Pune: book a slot');
      assert.equal(bookingFind.mock.callCount(), 0);
    });
  }

  it('sends people (not preview bots) straight to the booking page', async () => {
    const res = await request(app).get(shareUrl()).query({ date: TOMORROW }).set('User-Agent', BROWSER);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, bookingLink);
    assert.equal(bookingFind.mock.callCount(), 0);
  });

  it('needs no login', async () => {
    const res = await request(app).get(shareUrl()).set('User-Agent', FACEBOOK);
    assert.equal(res.status, 200);
  });

  it('returns 404 for an unknown, inactive or malformed turf id', async () => {
    const unknown = await request(app).get(shareUrl(new mongoose.Types.ObjectId())).set('User-Agent', FACEBOOK);
    assert.equal(unknown.status, 404);

    const malformed = await request(app).get(shareUrl('not-an-id')).set('User-Agent', FACEBOOK);
    assert.equal(malformed.status, 404);

    mock.method(Turf, 'findById', async () => Turf.hydrate({ ...turfData, isActive: false }));
    const inactive = await request(app).get(shareUrl()).set('User-Agent', BROWSER);
    assert.equal(inactive.status, 404);
  });

  it('escapes the turf name, so it cannot inject HTML or script', async () => {
    mock.method(Turf, 'findById', async () =>
      Turf.hydrate({ ...turfData, name: '<script>alert(1)</script> "Big" & Co', city: undefined }),
    );
    const res = await request(app).get(shareUrl()).set('User-Agent', FACEBOOK);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.text, /<script>alert/);
    assert.equal(
      ogContent(res.text, 'og:title'),
      '&lt;script&gt;alert(1)&lt;/script&gt; &quot;Big&quot; &amp; Co: book a slot',
    );
  });
});

describe('share preview text', () => {
  it('names the weekday for later dates', () => {
    const { title } = buildPreview({ turf, date: '2026-12-17', freeCount: 3, today: TODAY });
    assert.equal(title, 'Green Field Arena, Pune: 3 free slots on Thu, 17 Dec');
  });

  it('escapeHtml covers the characters that matter in attributes', () => {
    assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
