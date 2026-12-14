import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Converts a free-text address into coordinates using OpenStreetMap Nominatim.
 * @returns {Promise<{ lat: number, lng: number, displayName: string }>}
 */
export async function geocodeAddress(address) {
  const query = String(address ?? '').trim();
  if (!query) throw new ApiError(400, 'address is required');

  const url = new URL('/search', env.geocoder.baseUrl);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  if (env.geocoder.countryCodes) url.searchParams.set('countrycodes', env.geocoder.countryCodes);

  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': env.geocoder.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(env.geocoder.timeoutMs),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') throw new ApiError(504, 'Geocoding service timed out');
    throw new ApiError(502, 'Geocoding service is unreachable');
  }

  if (!response.ok) {
    throw new ApiError(502, `Geocoding service failed with status ${response.status}`);
  }

  const results = await response.json();
  const match = Array.isArray(results) ? results[0] : undefined;
  const lat = Number(match?.lat);
  const lng = Number(match?.lon);
  if (!match || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new ApiError(422, `Could not find a location for address: ${query}`);
  }

  return { lat, lng, displayName: match.display_name };
}
