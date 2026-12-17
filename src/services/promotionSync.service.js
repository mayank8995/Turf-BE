// Keeps Facebook promotion posts in step with bookings. When a slot on a promoted date is booked
// or freed, the post is edited: booked slots are marked "❌ Booked", the headline becomes
// "X of Y slots still free" (or "SOLD OUT"), and freed slots show as free again.
//
// Runs in the background after the booking request has answered: a slow or failing Facebook
// never delays or fails a booking. Syncs for the same turf and date run one after another, so
// an older picture of the day can't overwrite a newer one.
import { Promotion } from '../models/promotion.model.js';
import { Turf } from '../models/turf.model.js';
import { env } from '../config/env.js';
import { nowInTimezone } from '../utils/time.js';
import { getSlotsForDate } from './slot.service.js';
import { buildPromotionMessage } from './promotion.service.js';
import { editPagePost, isMetaConfigured } from './meta.service.js';

const MAX_POSTS_PER_DAY = 5; // a turf/date is rarely posted more than once (force)

const queues = new Map(); // "turfId|date" -> promise of the latest sync

/**
 * Brings the turf's posts for `date` up to date. Never throws; returns a promise that settles
 * when this sync (and any queued before it) is done, so callers may ignore it.
 */
export function syncPromotionsFor(turfId, date) {
  const key = `${turfId}|${date}`;
  const run = (queues.get(key) ?? Promise.resolve())
    .then(() => syncNow(turfId, date))
    .catch((err) => {
      if (env.nodeEnv !== 'test') console.warn(`Promotion sync failed for ${key}: ${err.message}`);
    });
  queues.set(key, run);
  run.finally(() => {
    if (queues.get(key) === run) queues.delete(key);
  });
  return run;
}

/** Resolves once every queued sync has finished. For tests and graceful shutdown. */
export function promotionSyncsIdle() {
  return Promise.all([...queues.values()]);
}

function updatedLine() {
  const time = new Date().toLocaleTimeString('en-IN', { timeZone: env.timezone, hour: 'numeric', minute: '2-digit' });
  return `🔄 Updated ${time}`;
}

/**
 * Slots to show in a post: the ones it listed, plus any free now (e.g. freed by a cancellation).
 * Slots that have started are dropped. Rain comes from the live forecast, or the posted value.
 */
export function slotsForPost(currentSlots, postedSlots) {
  const posted = new Map(postedSlots.map((s) => [s.startTime, s]));
  return currentSlots
    .filter((s) => s.status === 'free' || (s.status === 'booked' && posted.has(s.startTime)))
    .map((s) => ({
      startTime: s.startTime,
      endTime: s.endTime,
      rainChance: s.rainChance ?? posted.get(s.startTime)?.rainChance ?? null,
      booked: s.status === 'booked',
    }));
}

async function syncNow(turfId, date) {
  if (!isMetaConfigured()) return;
  const today = nowInTimezone(env.timezone).date;
  if (date < today) return; // nobody books past days

  const promotions = await Promotion.find({ turf: turfId, date }).sort({ createdAt: -1 }).limit(MAX_POSTS_PER_DAY);
  if (promotions.length === 0) return;
  const turf = await Turf.findById(turfId);
  if (!turf) return;

  const { slots } = await getSlotsForDate(turf, date);

  for (const promotion of promotions) {
    const postSlots = slotsForPost(slots, promotion.slots);
    const message = buildPromotionMessage({ turf, date, slots: postSlots, today, link: promotion.link });
    if (message === promotion.message) continue; // nothing changed for this post

    try {
      await editPagePost(promotion.facebook.postId, `${message}\n\n${updatedLine()}`);
    } catch (err) {
      // e.g. the post was deleted on Facebook. Leave the record as is; try the next post.
      if (env.nodeEnv !== 'test') console.warn(`Could not edit Facebook post ${promotion.facebook.postId}: ${err.message}`);
      continue;
    }
    promotion.message = message;
    promotion.soldOut = postSlots.length > 0 && postSlots.every((s) => s.booked);
    promotion.facebook.lastEditedAt = new Date();
    await promotion.save();
  }
}
