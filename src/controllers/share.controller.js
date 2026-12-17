// Link previews for turfs shared on Facebook (and other apps that show link cards).
//
// The frontend is a single-page React app: link-preview bots don't run JavaScript, so they
// would only see its empty index.html. This page gives them the turf's name and free slots
// as Open Graph tags; people who open the link are sent straight on to the booking page.
import mongoose from 'mongoose';
import { Turf } from '../models/turf.model.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { daysBetween, isValidDate, nowInTimezone } from '../utils/time.js';
import { getSlotsForDate } from '../services/slot.service.js';
import { bookingLinkFor, formatDate } from '../services/promotion.service.js';

const MAX_DAYS_AHEAD = 6;

// Apps that fetch a link to build its preview card. Anyone else is a person: redirect them.
const PREVIEW_BOTS =
  /facebookexternalhit|facebookcatalog|Facebot|meta-externalagent|Twitterbot|WhatsApp|LinkedInBot|Slackbot|TelegramBot|Discordbot|Pinterest|SkypeUriPreview|redditbot|Embedly|Google-PageRenderer/i;

const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The date to describe, or null when the link has none or it is no longer bookable. */
function shareDate(raw, today) {
  if (!raw || !isValidDate(raw)) return null;
  const offset = daysBetween(today, raw);
  return offset >= 0 && offset <= MAX_DAYS_AHEAD ? raw : null;
}

/** Title and description of the link card. Pure: no database or network. */
export function buildPreview({ turf, date, freeCount, today }) {
  const place = turf.city ? `${turf.name}, ${turf.city}` : turf.name;
  const sports = (turf.sports ?? []).map(capitalise).join(' · ');
  const basics = `${sports} · ₹${turf.pricePerHour}/hour · ${turf.address}`;

  if (!date) {
    return { title: `${place}: book a slot`, description: `${basics}. Full refund if rain is likely.` };
  }
  const offset = daysBetween(today, date);
  const when = offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : `on ${formatDate(date)}`;
  const title =
    freeCount === 0
      ? `${place}: fully booked ${when}`
      : `${place}: ${freeCount} free slot${freeCount === 1 ? '' : 's'} ${when}`;
  const action = freeCount === 0 ? 'See other days' : 'Book now';
  return { title, description: `${basics}. ${action}, with a full refund if rain is likely.` };
}

function previewHtml({ title, description, link }) {
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const l = escapeHtml(link);
  // JSON.stringify makes a safe JS string; "<" is escaped so it can't close the script tag.
  const jsLink = JSON.stringify(link).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<meta name="description" content="${d}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Sports Turf">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="robots" content="noindex">
</head>
<body>
<p><a href="${l}">${t}: continue to booking</a></p>
<script>location.replace(${jsLink});</script>
</body>
</html>`;
}

// GET /share/turfs/:id?date=YYYY-MM-DD  (public)
export async function shareTurf(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, 'Turf not found');
  const turf = await Turf.findById(id);
  if (!turf || !turf.isActive) throw new ApiError(404, 'Turf not found');

  const link = bookingLinkFor(turf._id);
  res.set('Cache-Control', 'public, max-age=300');

  if (!PREVIEW_BOTS.test(req.get('user-agent') ?? '')) {
    return res.redirect(302, link);
  }

  const today = nowInTimezone(env.timezone).date;
  const date = shareDate(req.query.date, today);
  let freeCount = null;
  if (date) {
    // No weather: preview bots give up quickly, and the card doesn't show rain per slot.
    const { slots } = await getSlotsForDate(turf, date, { withWeather: false });
    freeCount = slots.filter((s) => s.status === 'free').length;
  }

  const preview = buildPreview({ turf, date, freeCount, today });
  res.type('html').send(previewHtml({ ...preview, link }));
}
