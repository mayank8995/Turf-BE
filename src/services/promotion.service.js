// Builds the Facebook post that advertises a turf's free slots. Pure functions: easy to test
// and to preview (dryRun) before anything is published.
import { env } from '../config/env.js';
import { daysBetween } from '../utils/time.js';

const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const hashtag = (s) => `#${String(s).replace(/[^\p{L}\p{N}]/gu, '')}`;

/** "2026-12-20" -> "Sun, 20 Dec" (calendar date, no timezone shift). */
export function formatDate(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function rainLabel(rainChance) {
  if (rainChance === null || rainChance === undefined) return '';
  if (rainChance > env.booking.rainWarningThreshold) return ` · 🌧️ ${rainChance}% rain`;
  if (rainChance >= 30) return ` · 🌦️ ${rainChance}% rain`;
  return ` · ☀️ ${rainChance}% rain`;
}

export function bookingLinkFor(turfId) {
  return env.meta.bookingLink.replace(':id', encodeURIComponent(String(turfId)));
}

/**
 * @param turf  Turf document
 * @param date  YYYY-MM-DD
 * @param freeSlots  [{ startTime, endTime, rainChance }], in time order
 * @param today YYYY-MM-DD, to say "today"/"tomorrow" instead of a date
 */
export function buildPromotionMessage({ turf, date, freeSlots, today, link }) {
  const offset = daysBetween(today, date);
  const when = offset === 0 ? `today (${formatDate(date)})` : offset === 1 ? `tomorrow (${formatDate(date)})` : formatDate(date);
  const place = turf.city ? `${turf.name}, ${turf.city}` : turf.name;
  const sports = (turf.sports ?? []).map(capitalise).join(' · ');

  // Every free slot is listed. A long post is collapsed by Facebook itself, with its own
  // "See more" that expands the full list. A day of hourly slots (at most 24 lines) is far
  // below Facebook's ~63,000-character post limit.
  const lines = [
    `🏟️ ${place}: ${freeSlots.length} free slot${freeSlots.length === 1 ? '' : 's'} ${when}`,
    `${sports} · ₹${turf.pricePerHour}/hour`,
    '',
    ...freeSlots.map((s) => `🕒 ${s.startTime}–${s.endTime}${rainLabel(s.rainChance)}`),
    '',
    `📍 ${turf.address}`,
  ];
  if (freeSlots.some((s) => s.rainChance > env.booking.rainWarningThreshold)) {
    lines.push('Rain on the way? Cancel late with a full refund if rain is likely.');
  }
  if (link) lines.push(`Book now 👉 ${link}`);
  lines.push('', [hashtag('SportsTurf'), turf.city && hashtag(turf.city), ...(turf.sports ?? []).map(hashtag)].filter(Boolean).join(' '));
  return lines.join('\n');
}

