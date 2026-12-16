import 'dotenv/config';

/**
 * Validates APP_TIMEZONE and fixes its spelling. Node accepts "asia/kolkata" or other
 * lowercase spellings, but Open-Meteo rejects them (HTTP 400), which would silently turn
 * every rain chance into null. So normalise to the canonical IANA spelling here.
 */
export function normalizeTimezone(raw) {
  const tz = String(raw ?? '').trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new Error(`APP_TIMEZONE "${raw}" is not a valid IANA timezone (e.g. Asia/Kolkata)`);
  }
  const known = Intl.supportedValuesOf('timeZone').find((z) => z.toLowerCase() === tz.toLowerCase());
  if (known) return known;
  // Single-word zones are abbreviations: "utc" -> "UTC", "gmt" -> "GMT".
  if (!tz.includes('/')) return tz.toUpperCase();
  // Not in Node's list (e.g. "Asia/Kolkata" is listed only as its old alias "Asia/Calcutta"):
  // capitalise each part, "asia/kolkata" or "ASIA/KOLKATA" -> "Asia/Kolkata",
  // "america/new_york" -> "America/New_York".
  if (tz === tz.toLowerCase() || tz === tz.toUpperCase()) {
    return tz
      .toLowerCase()
      .split('/')
      .map((part) => part.replace(/(^|[_-])([a-z])/g, (m, sep, c) => sep + c.toUpperCase()))
      .join('/');
  }
  return tz;
}

function num(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const required = ['MONGO_URI', 'JWT_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI,
  jwt: {
    secret: process.env.JWT_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  geocoder: {
    // OpenStreetMap Nominatim (free, no key). Usage policy: max 1 request/second,
    // and send a User-Agent that identifies the app.
    baseUrl: process.env.GEOCODER_BASE_URL || 'https://nominatim.openstreetmap.org',
    userAgent: process.env.GEOCODER_USER_AGENT || 'sports-turf-be/1.0',
    countryCodes: process.env.GEOCODER_COUNTRY_CODES || '', // e.g. "in" to restrict results to India
    timeoutMs: Number(process.env.GEOCODER_TIMEOUT_MS) || 5000,
  },
  // Turfs are assumed to be in this timezone (slot times, "today", weather hours).
  timezone: normalizeTimezone(process.env.APP_TIMEZONE || 'Asia/Kolkata'),
  weather: {
    // Open-Meteo free forecast API: no key, non-commercial use, limits counted per IP address
    // (on shared hosts like Render other apps share that quota, hence the call reduction below).
    baseUrl: process.env.WEATHER_BASE_URL || 'https://api.open-meteo.com',
    // Forecasts are cached per area: coordinates rounded to this many decimals (2 ≈ 1 km).
    gridDecimals: Number(process.env.WEATHER_GRID_DECIMALS ?? 2),
    // After HTTP 429, stop calling for Retry-After seconds, or this long if the header is missing.
    rateLimitBackoffMs: Number(process.env.WEATHER_RATE_LIMIT_BACKOFF_MS) || 10 * 60 * 1000,
    // Kept short on purpose: slow weather must never hold up slot listing or booking.
    timeoutMs: Number(process.env.WEATHER_TIMEOUT_MS) || 2500,
    cacheTtlMs: Number(process.env.WEATHER_CACHE_TTL_MS) || 60 * 60 * 1000,
    failureCacheTtlMs: Number(process.env.WEATHER_FAILURE_CACHE_TTL_MS) || 60 * 1000,
    forecastDays: 16, // Open-Meteo forecast horizon
  },
  // WeatherAPI.com (free plan, needs WEATHERAPI_KEY). Used first for the next `days` days because
  // its quota is tied to the key, not the server's shared IP. Open-Meteo covers later dates and
  // is the fallback whenever WeatherAPI fails. Leave the key empty to use Open-Meteo only.
  weatherApi: {
    key: (process.env.WEATHERAPI_KEY || '').trim(),
    baseUrl: process.env.WEATHERAPI_BASE_URL || 'https://api.weatherapi.com',
    days: Number(process.env.WEATHERAPI_DAYS ?? 3),
    cacheTtlMs: Number(process.env.WEATHERAPI_CACHE_TTL_MS) || 15 * 60 * 1000,
  },
  rateLimit: {
    enabled: process.env.RATE_LIMIT_ENABLED !== 'false',
    // Hops of reverse proxy in front of the app (Render/Heroku/etc: 1). Needed so the limiter sees
    // each client's real IP instead of the proxy's. Keep 0 when the app is reached directly,
    // otherwise clients could fake their IP with an X-Forwarded-For header.
    trustProxy: Number(process.env.TRUST_PROXY ?? 0),
    // Every /api/v1 request, per IP.
    global: { windowMs: num('RATE_LIMIT_WINDOW_MS', 15 * 60_000), limit: num('RATE_LIMIT_MAX', 300) },
    // Failed logins only, per IP (successful logins don't count).
    login: { windowMs: num('LOGIN_RATE_LIMIT_WINDOW_MS', 15 * 60_000), limit: num('LOGIN_RATE_LIMIT_MAX', 10) },
    // New accounts, per IP.
    register: { windowMs: num('REGISTER_RATE_LIMIT_WINDOW_MS', 60 * 60_000), limit: num('REGISTER_RATE_LIMIT_MAX', 5) },
    // Booking, cancelling and turf changes, per logged-in user.
    writes: { windowMs: num('WRITE_RATE_LIMIT_WINDOW_MS', 10 * 60_000), limit: num('WRITE_RATE_LIMIT_MAX', 30) },
  },
  // Meta Graph API: the platform's Facebook Page, where turf owners promote free slots.
  // Page token: long-lived user token exchanged for a Page token, which does not expire.
  meta: {
    graphBaseUrl: process.env.META_GRAPH_BASE_URL || 'https://graph.facebook.com',
    graphVersion: process.env.META_GRAPH_VERSION || 'v25.0',
    pageId: (process.env.META_PAGE_ID || '').trim(),
    pageToken: (process.env.META_PAGE_TOKEN || '').trim(),
    timeoutMs: Number(process.env.META_TIMEOUT_MS) || 8000,
    // Link in each post. ":id" is replaced with the turf id, e.g. https://site/turfs/:id
    bookingLink: process.env.PROMOTION_LINK || 'https://turf-fe.vercel.app',
    // Same turf and date can't be promoted again within this window (stops double posts).
    repromoteAfterMinutes: Number(process.env.PROMOTION_COOLDOWN_MINUTES ?? 30),
  },
  booking: {
    // Booking a slot whose chance of rain is above this % needs explicit acknowledgement.
    rainWarningThreshold: Number(process.env.RAIN_WARNING_THRESHOLD ?? 60),
  },
  refund: {
    fullRefundHours: Number(process.env.FULL_REFUND_HOURS ?? 24), // cancel this early or more → 100%
    lateCancelPercent: Number(process.env.LATE_CANCEL_REFUND_PERCENT ?? 50), // otherwise → this %
    // "Rain check": a late cancellation is still 100% if chance of rain is above this %.
    rainThreshold: Number(process.env.RAIN_REFUND_THRESHOLD ?? process.env.RAIN_WARNING_THRESHOLD ?? 60),
  },
};
