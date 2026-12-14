import 'dotenv/config';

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
  timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  weather: {
    // Open-Meteo forecast API (free, no key; non-commercial use).
    baseUrl: process.env.WEATHER_BASE_URL || 'https://api.open-meteo.com',
    // Kept short on purpose: slow weather must never hold up slot listing or booking.
    timeoutMs: Number(process.env.WEATHER_TIMEOUT_MS) || 2500,
    cacheTtlMs: Number(process.env.WEATHER_CACHE_TTL_MS) || 30 * 60 * 1000,
    failureCacheTtlMs: Number(process.env.WEATHER_FAILURE_CACHE_TTL_MS) || 60 * 1000,
    forecastDays: 16, // Open-Meteo forecast horizon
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
