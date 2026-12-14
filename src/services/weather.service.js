import { env } from '../config/env.js';
import { addDays, daysBetween, nowInTimezone } from '../utils/time.js';

// Two free providers, tried in order for each date:
//  1. WeatherAPI.com: needs WEATHERAPI_KEY; quota is per key, so other apps on a shared host
//     (e.g. Render) can't use it up. Covers the next env.weatherApi.days days.
//  2. Open-Meteo: no key; quota is per IP. Covers 16 days, so it handles later dates and is
//     the fallback whenever WeatherAPI fails.
//
// Both keep calls to a minimum:
//  - one call fetches the provider's whole forecast window for an area, cached per area
//  - nearby turfs share an area (coordinates rounded to env.weather.gridDecimals)
//  - concurrent requests for the same area share one in-flight call
//  - after a rate-limit response, that provider gets no calls until the backoff ends
//  - other failures are cached briefly so a slow/down API doesn't add its timeout to every request

const cache = new Map(); // "provider|lat,lng|today" -> { expiresAt, value }
const inFlight = new Map(); // same key -> Promise<value>
const rateLimitedUntil = new Map(); // provider name -> timestamp

export function clearWeatherCache() {
  cache.clear();
  inFlight.clear();
  rateLimitedUntil.clear();
}

const providers = [
  {
    name: 'weatherapi',
    enabled: () => Boolean(env.weatherApi.key),
    days: () => env.weatherApi.days,
    cacheTtlMs: () => env.weatherApi.cacheTtlMs,
    fetch: fetchWeatherApi,
  },
  {
    name: 'open-meteo',
    enabled: () => true,
    days: () => env.weather.forecastDays,
    cacheTtlMs: () => env.weather.cacheTtlMs,
    fetch: fetchOpenMeteo,
  },
];

/**
 * Hourly chance of rain (%) for one local date at a location.
 * Never throws: when no provider can answer, returns { available: false, reason }.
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

  let failure = { available: false, reason: 'no_data' };
  for (const provider of providers) {
    if (!provider.enabled() || offset >= provider.days()) continue;

    const forecast = await getAreaForecast(provider, lat, lng, today);
    const byHour = forecast.available ? forecast.byDate[date] : undefined;
    if (byHour) return { available: true, source: provider.name, byHour };

    // Remember the first provider's failure: it explains why the fallback was needed.
    if (failure.reason === 'no_data' && !forecast.available) failure = forecast;
  }
  return failure;
}

async function getAreaForecast(provider, lat, lng, today) {
  const d = env.weather.gridDecimals;
  const area = { lat: Number(lat.toFixed(d)), lng: Number(lng.toFixed(d)) };
  // `today` is part of the key so the window rolls over at local midnight.
  const key = `${provider.name}|${area.lat},${area.lng}|${today}`;

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  if (Date.now() < (rateLimitedUntil.get(provider.name) ?? 0)) {
    return { available: false, reason: 'http_429' };
  }

  if (!inFlight.has(key)) {
    const request = provider
      .fetch(area, today, provider.days())
      .then((value) => {
        const ttl = value.available ? provider.cacheTtlMs() : env.weather.failureCacheTtlMs;
        cache.set(key, { expiresAt: Date.now() + ttl, value });
        return value;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
  }
  return inFlight.get(key);
}

function pauseProvider(name, response) {
  const backoffMs = retryAfterMs(response.headers?.get?.('retry-after')) ?? env.weather.rateLimitBackoffMs;
  rateLimitedUntil.set(name, Date.now() + backoffMs);
  return unavailable(name, 'http_429', `rate limited, pausing calls for ${Math.round(backoffMs / 1000)}s`);
}

// --- WeatherAPI.com -----------------------------------------------------------

// Error codes from https://www.weatherapi.com/docs/ that mean "quota used up".
const WEATHERAPI_QUOTA_CODES = new Set([2007]);

async function fetchWeatherApi({ lat, lng }, _today, days) {
  const url = new URL('/v1/forecast.json', env.weatherApi.baseUrl);
  url.searchParams.set('key', env.weatherApi.key);
  url.searchParams.set('q', `${lat},${lng}`);
  url.searchParams.set('days', String(days));
  url.searchParams.set('aqi', 'no');
  url.searchParams.set('alerts', 'no');
  // Never log `url`: it contains the API key.

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(env.weather.timeoutMs) });

    if (!response.ok) {
      // Errors look like { error: { code: 2006, message: "API key is invalid." } }
      const error = await response.json().then((b) => b?.error).catch(() => undefined);
      if (response.status === 429 || WEATHERAPI_QUOTA_CODES.has(error?.code)) {
        return pauseProvider('weatherapi', response);
      }
      return unavailable('weatherapi', `http_${response.status}`, error?.message);
    }

    const body = await response.json();
    const days = body?.forecast?.forecastday;
    if (!Array.isArray(days)) return unavailable('weatherapi', 'bad_response');

    if (body.location?.tz_id && body.location.tz_id !== env.timezone) {
      // Hours are in the location's local time; slots are in APP_TIMEZONE.
      console.warn(`WeatherAPI location timezone ${body.location.tz_id} differs from APP_TIMEZONE ${env.timezone}`);
    }

    // hour[].time looks like "2026-12-14 06:00" (location local time)
    const byDate = {};
    for (const day of days) {
      for (const hour of day?.hour ?? []) {
        const chance = Number(hour?.chance_of_rain);
        if (typeof hour?.time !== 'string' || !Number.isFinite(chance)) continue;
        (byDate[hour.time.slice(0, 10)] ??= {})[hour.time.slice(11, 13)] = chance;
      }
    }
    if (Object.keys(byDate).length === 0) return unavailable('weatherapi', 'no_data');
    return { available: true, byDate };
  } catch (err) {
    return unavailable('weatherapi', err.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
}

// --- Open-Meteo ---------------------------------------------------------------

async function fetchOpenMeteo({ lat, lng }, today, days) {
  const url = new URL('/v1/forecast', env.weather.baseUrl);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set('hourly', 'precipitation_probability');
  url.searchParams.set('timezone', env.timezone);
  url.searchParams.set('start_date', today);
  url.searchParams.set('end_date', addDays(today, days - 1));

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(env.weather.timeoutMs) });

    if (response.status === 429) return pauseProvider('open-meteo', response);
    if (!response.ok) {
      // Open-Meteo explains rejections in the body, e.g. { error: true, reason: "Invalid timezone" }.
      const detail = await response.json().then((b) => b?.reason).catch(() => undefined);
      return unavailable('open-meteo', `http_${response.status}`, detail);
    }

    const body = await response.json();
    const times = body?.hourly?.time;
    const chances = body?.hourly?.precipitation_probability;
    if (!Array.isArray(times) || !Array.isArray(chances)) return unavailable('open-meteo', 'bad_response');

    // times look like "2026-12-14T06:00", already in the requested timezone
    const byDate = {};
    times.forEach((time, i) => {
      if (typeof time !== 'string' || !Number.isFinite(chances[i])) return;
      (byDate[time.slice(0, 10)] ??= {})[time.slice(11, 13)] = chances[i];
    });
    if (Object.keys(byDate).length === 0) return unavailable('open-meteo', 'no_data');
    return { available: true, byDate };
  } catch (err) {
    return unavailable('open-meteo', err.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
}

// --- helpers --------------------------------------------------------------------

/** Parses a Retry-After header (seconds or HTTP date) into milliseconds, or null. */
function retryAfterMs(header) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function unavailable(provider, reason, detail) {
  if (env.nodeEnv !== 'test') {
    console.warn(`Weather unavailable from ${provider}: ${reason}${detail ? ` (${detail})` : ''}`);
  }
  return { available: false, reason };
}

/** Rain chance for the hour a slot starts in, or null if unknown. */
export function rainChanceForSlot(weather, startTime) {
  if (!weather.available) return null;
  return weather.byHour[startTime.slice(0, 2)] ?? null;
}
