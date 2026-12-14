import { env } from '../config/env.js';
import { daysBetween, nowInTimezone } from '../utils/time.js';

// In-memory cache: "lat,lng,date" -> { expiresAt, value }. Failures are cached briefly
// so a slow or down weather API doesn't add its timeout to every request.
const cache = new Map();

export function clearWeatherCache() {
  cache.clear();
}

/**
 * Hourly chance of rain (%) for one local date at a location.
 * Never throws: when the forecast can't be fetched, returns { available: false, reason }.
 *
 * @returns {Promise<{ available: true, byHour: Record<string, number> } | { available: false, reason: string }>}
 *   byHour is keyed by local hour "00".."23".
 */
export async function getHourlyRainChance({ lat, lng, date }) {
  const today = nowInTimezone(env.timezone).date;
  const offset = daysBetween(today, date);
  if (offset < 0 || offset >= env.weather.forecastDays) {
    return { available: false, reason: 'outside_forecast_range' };
  }

  const key = `${lat.toFixed(2)},${lng.toFixed(2)},${date}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const value = await fetchRainChance({ lat, lng, date });
  const ttl = value.available ? env.weather.cacheTtlMs : env.weather.failureCacheTtlMs;
  cache.set(key, { expiresAt: Date.now() + ttl, value });
  return value;
}

async function fetchRainChance({ lat, lng, date }) {
  const url = new URL('/v1/forecast', env.weather.baseUrl);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set('hourly', 'precipitation_probability');
  url.searchParams.set('timezone', env.timezone);
  url.searchParams.set('start_date', date);
  url.searchParams.set('end_date', date);

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(env.weather.timeoutMs) });
    if (!response.ok) {
      // Open-Meteo explains rejections in the body, e.g. { error: true, reason: "Invalid timezone" }.
      const detail = await response.json().then((b) => b?.reason).catch(() => undefined);
      return unavailable(`http_${response.status}`, detail);
    }

    const body = await response.json();
    const times = body?.hourly?.time;
    const chances = body?.hourly?.precipitation_probability;
    if (!Array.isArray(times) || !Array.isArray(chances)) return unavailable('bad_response');

    const byHour = {};
    times.forEach((time, i) => {
      // time looks like "2026-12-14T06:00" (already in the requested timezone)
      if (typeof time === 'string' && time.startsWith(date) && Number.isFinite(chances[i])) {
        byHour[time.slice(11, 13)] = chances[i];
      }
    });
    if (Object.keys(byHour).length === 0) return unavailable('no_data');
    return { available: true, source: 'open-meteo', byHour };
  } catch (err) {
    return unavailable(err.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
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
