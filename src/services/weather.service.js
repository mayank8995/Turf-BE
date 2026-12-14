import { env } from '../config/env.js';
import { addDays, daysBetween, nowInTimezone } from '../utils/time.js';

// Keeps Open-Meteo calls to a minimum (its free tier is rate-limited per IP, and on shared hosts
// like Render other apps eat into that quota):
//  - one call fetches the whole forecast window for an area, cached per area (not per date)
//  - nearby turfs share an area (coordinates rounded to env.weather.gridDecimals)
//  - concurrent requests for the same area share one in-flight call
//  - after HTTP 429, no calls at all until the backoff ends
//  - other failures are cached briefly so a slow/down API doesn't add its timeout to every request

const cache = new Map(); // areaKey -> { expiresAt, value }
const inFlight = new Map(); // areaKey -> Promise<value>
let rateLimitedUntil = 0;

export function clearWeatherCache() {
  cache.clear();
  inFlight.clear();
  rateLimitedUntil = 0;
}

/**
 * Hourly chance of rain (%) for one local date at a location.
 * Never throws: when the forecast can't be fetched, returns { available: false, reason }.
 *
 * @returns {Promise<{ available: true, source: string, byHour: Record<string, number> } | { available: false, reason: string }>}
 *   byHour is keyed by local hour "00".."23".
 */
export async function getHourlyRainChance({ lat, lng, date }) {
  const today = nowInTimezone(env.timezone).date;
  const offset = daysBetween(today, date);
  if (offset < 0 || offset >= env.weather.forecastDays) {
    return { available: false, reason: 'outside_forecast_range' };
  }

  const forecast = await getAreaForecast(lat, lng, today);
  if (!forecast.available) return forecast;

  const byHour = forecast.byDate[date];
  if (!byHour) return { available: false, reason: 'no_data' };
  return { available: true, source: forecast.source, byHour };
}

async function getAreaForecast(lat, lng, today) {
  const d = env.weather.gridDecimals;
  const area = { lat: Number(lat.toFixed(d)), lng: Number(lng.toFixed(d)) };
  // `today` is part of the key so the window rolls over at local midnight.
  const key = `${area.lat},${area.lng},${today}`;

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  if (Date.now() < rateLimitedUntil) return { available: false, reason: 'http_429' };

  if (!inFlight.has(key)) {
    const request = fetchForecast(area, today)
      .then((value) => {
        const ttl = value.available ? env.weather.cacheTtlMs : env.weather.failureCacheTtlMs;
        cache.set(key, { expiresAt: Date.now() + ttl, value });
        return value;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
  }
  return inFlight.get(key);
}

async function fetchForecast({ lat, lng }, today) {
  const url = new URL('/v1/forecast', env.weather.baseUrl);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set('hourly', 'precipitation_probability');
  url.searchParams.set('timezone', env.timezone);
  url.searchParams.set('start_date', today);
  url.searchParams.set('end_date', addDays(today, env.weather.forecastDays - 1));

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(env.weather.timeoutMs) });

    if (response.status === 429) {
      const backoffMs = retryAfterMs(response.headers?.get?.('retry-after')) ?? env.weather.rateLimitBackoffMs;
      rateLimitedUntil = Date.now() + backoffMs;
      return unavailable('http_429', `rate limited, pausing weather calls for ${Math.round(backoffMs / 1000)}s`);
    }
    if (!response.ok) {
      // Open-Meteo explains rejections in the body, e.g. { error: true, reason: "Invalid timezone" }.
      const detail = await response.json().then((b) => b?.reason).catch(() => undefined);
      return unavailable(`http_${response.status}`, detail);
    }

    const body = await response.json();
    const times = body?.hourly?.time;
    const chances = body?.hourly?.precipitation_probability;
    if (!Array.isArray(times) || !Array.isArray(chances)) return unavailable('bad_response');

    // times look like "2026-12-14T06:00", already in the requested timezone
    const byDate = {};
    times.forEach((time, i) => {
      if (typeof time !== 'string' || !Number.isFinite(chances[i])) return;
      const date = time.slice(0, 10);
      (byDate[date] ??= {})[time.slice(11, 13)] = chances[i];
    });
    if (Object.keys(byDate).length === 0) return unavailable('no_data');
    return { available: true, source: 'open-meteo', byDate };
  } catch (err) {
    return unavailable(err.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
}

/** Parses a Retry-After header (seconds or HTTP date) into milliseconds, or null. */
function retryAfterMs(header) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function unavailable(reason, detail) {
  if (env.nodeEnv !== 'test') console.warn(`Weather unavailable: ${reason}${detail ? ` (${detail})` : ''}`);
  return { available: false, reason };
}

/** Rain chance for the hour a slot starts in, or null if unknown. */
export function rainChanceForSlot(weather, startTime) {
  if (!weather.available) return null;
  return weather.byHour[startTime.slice(0, 2)] ?? null;
}
