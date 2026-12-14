// WeatherAPI.com as primary provider, Open-Meteo as fallback. No real network, fixed clock.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.WEATHERAPI_KEY = 'test-weatherapi-key';
process.env.WEATHERAPI_DAYS = '3';
process.env.WEATHER_TIMEOUT_MS = '150';

const { getHourlyRainChance, clearWeatherCache } = await import('../src/services/weather.service.js');
const { addDays } = await import('../src/utils/time.js');

const NOW = Date.parse('2026-12-14T04:30:00Z'); // 10:00 IST
const TODAY = '2026-12-14';
const PUNE = { lat: 18.5204, lng: 73.8567 };

// --- fake providers --------------------------------------------------------------

function weatherApiBody(days, chanceFor) {
  return {
    location: { name: 'Pune', tz_id: 'Asia/Kolkata' },
    forecast: {
      forecastday: Array.from({ length: days }, (_, i) => {
        const date = addDays(TODAY, i);
        return {
          date,
          hour: Array.from({ length: 24 }, (_, h) => {
            const hh = String(h).padStart(2, '0');
            return { time: `${date} ${hh}:00`, chance_of_rain: chanceFor(hh, date), will_it_rain: 0 };
          }),
        };
      }),
    },
  };
}

function openMeteoBody(url, chanceFor) {
  const q = new URL(url).searchParams;
  const time = [];
  const precipitation_probability = [];
  for (let d = q.get('start_date'); d <= q.get('end_date'); d = addDays(d, 1)) {
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      time.push(`${d}T${hh}:00`);
      precipitation_probability.push(chanceFor(hh, d));
    }
  }
  return { hourly: { time, precipitation_probability } };
}

const json = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(headers),
  json: async () => body,
});

/**
 * Routes fetch by host. `weatherapi` / `openMeteo` are handlers (url) => response.
 * Returns counters of calls per provider.
 */
function mockProviders({ weatherapi, openMeteo }) {
  const calls = { weatherapi: [], openMeteo: [] };
  mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    if (u.host === 'api.weatherapi.com') {
      calls.weatherapi.push(u);
      return weatherapi(u);
    }
    if (u.host === 'api.open-meteo.com') {
      calls.openMeteo.push(u);
      return openMeteo(u);
    }
    throw new Error(`Unexpected network call: ${url}`);
  });
  return calls;
}

const weatherApiOk = () => json(200, weatherApiBody(3, (hh) => (hh === '18' ? 75 : 12)));
const openMeteoOk = (u) => json(200, openMeteoBody(u, (hh) => (hh === '18' ? 40 : 5)));

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  clearWeatherCache();
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

// --- tests -----------------------------------------------------------------------

describe('WeatherAPI primary, Open-Meteo fallback', () => {
  it('uses WeatherAPI chance_of_rain for dates within its range', async () => {
    const calls = mockProviders({ weatherapi: weatherApiOk, openMeteo: openMeteoOk });
    const w = await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 1) });

    assert.equal(w.available, true);
    assert.equal(w.source, 'weatherapi');
    assert.equal(w.byHour['18'], 75);
    assert.equal(w.byHour['06'], 12);
    assert.equal(calls.openMeteo.length, 0);

    const q = calls.weatherapi[0].searchParams;
    assert.equal(q.get('key'), 'test-weatherapi-key');
    assert.equal(q.get('q'), '18.52,73.86');
    assert.equal(q.get('days'), '3');
  });

  it('serves all its days from one cached call', async () => {
    const calls = mockProviders({ weatherapi: weatherApiOk, openMeteo: openMeteoOk });
    for (const i of [0, 1, 2, 1, 0]) {
      assert.equal((await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, i) })).source, 'weatherapi');
    }
    assert.equal(calls.weatherapi.length, 1);
  });

  it('uses Open-Meteo for dates beyond the WeatherAPI range', async () => {
    const calls = mockProviders({ weatherapi: weatherApiOk, openMeteo: openMeteoOk });
    const w = await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 5) });
    assert.equal(w.source, 'open-meteo');
    assert.equal(w.byHour['18'], 40);
    assert.equal(calls.weatherapi.length, 0);
  });

  for (const [label, handler] of [
    ['an invalid key (401)', () => json(401, { error: { code: 2006, message: 'API key is invalid.' } })],
    ['a server error (500)', () => json(500, {})],
    ['a bad response', () => json(200, { nope: true })],
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
  ]) {
    it(`falls back to Open-Meteo on ${label}`, async () => {
      const calls = mockProviders({ weatherapi: handler, openMeteo: openMeteoOk });
      const w = await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 1) });
      assert.equal(w.available, true);
      assert.equal(w.source, 'open-meteo');
      assert.equal(calls.weatherapi.length, 1);
      assert.equal(calls.openMeteo.length, 1);
    });
  }

  it('falls back to Open-Meteo when WeatherAPI is slow', async () => {
    // WeatherAPI never answers; it only settles when the request timeout aborts it.
    mock.method(globalThis, 'fetch', (url, { signal }) => {
      const u = new URL(url);
      if (u.host === 'api.weatherapi.com') {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      return Promise.resolve(openMeteoOk(u));
    });
    const started = performance.now();
    const w = await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 1) });
    assert.equal(w.source, 'open-meteo');
    assert.ok(performance.now() - started < 1500);
  });

  it('pauses WeatherAPI after its monthly quota error and keeps using Open-Meteo', async () => {
    const calls = mockProviders({
      weatherapi: () => json(403, { error: { code: 2007, message: 'API key has exceeded calls per month quota.' } }),
      openMeteo: openMeteoOk,
    });
    await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 1) });
    // A different area: WeatherAPI is paused, so only Open-Meteo is called.
    const w = await getHourlyRainChance({ lat: 19.13, lng: 72.83, date: addDays(TODAY, 1) });
    assert.equal(w.source, 'open-meteo');
    assert.equal(calls.weatherapi.length, 1);
    assert.equal(calls.openMeteo.length, 2);
  });

  it('reports the WeatherAPI failure reason when both providers fail', async () => {
    mockProviders({
      weatherapi: () => json(401, { error: { code: 2006, message: 'API key is invalid.' } }),
      openMeteo: () => json(429, {}, { 'retry-after': '60' }),
    });
    const w = await getHourlyRainChance({ ...PUNE, date: addDays(TODAY, 1) });
    assert.deepEqual(w, { available: false, reason: 'http_401' });
  });
});
