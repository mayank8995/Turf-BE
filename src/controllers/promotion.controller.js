import { Turf } from '../models/turf.model.js';
import { Promotion } from '../models/promotion.model.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { daysBetween, isValidDate, nowInTimezone } from '../utils/time.js';
import { getSlotsForDate } from '../services/slot.service.js';
import { bookingLinkFor, buildPromotionMessage } from '../services/promotion.service.js';
import { getPostStats, isMetaConfigured, publishPagePost } from '../services/meta.service.js';

const MAX_DAYS_AHEAD = 6; // promote this week only; rain forecasts get vague further out
const LIST_LIMIT = 20;

async function findOwnedActiveTurf(id, userId) {
  const turf = await Turf.findById(id);
  if (!turf || !turf.isActive) throw new ApiError(404, 'Turf not found');
  if (!turf.owner.equals(userId)) throw new ApiError(403, 'Only the owner of this turf can promote it');
  return turf;
}

function promotionDate(raw, today) {
  const date = raw ?? today;
  if (!isValidDate(date)) throw new ApiError(400, 'date must be a valid date in YYYY-MM-DD format');
  const offset = daysBetween(today, date);
  if (offset < 0 || offset > MAX_DAYS_AHEAD) {
    throw new ApiError(400, `date must be between today and ${MAX_DAYS_AHEAD} days ahead`);
  }
  return date;
}

// POST /turfs/:id/promote  { date?, dryRun?, force? }
// Publishes the turf's free slots for `date` (default today), with rain chances, to the
// platform's Facebook Page. dryRun: return the post text without publishing.
export async function promoteTurf(req, res) {
  const { dryRun = false, force = false } = req.body ?? {};
  const today = nowInTimezone(env.timezone).date;
  const date = promotionDate(req.body?.date, today);
  const turf = await findOwnedActiveTurf(req.params.id, req.user.id);

  const { slots } = await getSlotsForDate(turf, date);
  const freeSlots = slots
    .filter((s) => s.status === 'free')
    .map(({ startTime, endTime, rainChance }) => ({ startTime, endTime, rainChance }));
  if (freeSlots.length === 0) {
    throw new ApiError(409, `No free slots left on ${date}, nothing to promote`, { code: 'NO_FREE_SLOTS' });
  }

  const link = bookingLinkFor(turf._id);
  const message = buildPromotionMessage({ turf, date, slots: freeSlots, today, link });

  if (dryRun === true) {
    return res.json({ success: true, data: { dryRun: true, date, freeSlots, message, link } });
  }

  // A double click (or a retry after a slow response) must not post the same thing twice.
  const cooldownMs = env.meta.repromoteAfterMinutes * 60_000;
  const recent = await Promotion.findOne({
    turf: turf._id,
    date,
    createdAt: { $gte: new Date(Date.now() - cooldownMs) },
  }).select('createdAt facebook');
  if (recent && force !== true) {
    throw new ApiError(409, `This date was already promoted at ${recent.createdAt.toISOString()}. Send "force": true to post again.`, {
      code: 'ALREADY_PROMOTED',
      details: { promotion: recent._id, permalinkUrl: recent.facebook?.permalinkUrl ?? null },
    });
  }

  const post = await publishPagePost({ message, link });

  try {
    const promotion = await Promotion.create({
      turf: turf._id,
      createdBy: req.user.id,
      date,
      slots: freeSlots,
      message,
      link,
      facebook: { postId: post.id, permalinkUrl: post.permalinkUrl },
    });
    res.status(201).json({ success: true, data: promotion });
  } catch (err) {
    // The post is live on Facebook but we couldn't record it: log the id so it can be found.
    console.error(`Facebook post ${post.id} published but not saved for turf ${turf._id}:`, err.message);
    throw err;
  }
}

// GET /turfs/:id/promotions — the turf's recent Facebook posts with live engagement.
// If Facebook is slow or down, posts are still listed, with stats: null.
export async function listPromotions(req, res) {
  const turf = await findOwnedActiveTurf(req.params.id, req.user.id);
  const promotions = await Promotion.find({ turf: turf._id }).sort({ createdAt: -1 }).limit(LIST_LIMIT).lean();

  const stats = isMetaConfigured()
    ? await Promise.allSettled(promotions.map((p) => getPostStats(p.facebook.postId)))
    : promotions.map(() => ({ status: 'rejected', reason: { code: 'META_NOT_CONFIGURED' } }));

  const totals = { reactions: 0, comments: 0, shares: 0, views: 0 };
  const data = promotions.map((p, i) => {
    const result = stats[i];
    if (result.status !== 'fulfilled') {
      return { ...p, stats: null, statsError: result.reason?.code ?? 'META_API_ERROR' };
    }
    for (const k of Object.keys(totals)) totals[k] += result.value[k] ?? 0;
    return { ...p, stats: result.value };
  });

  const failed = data.filter((p) => p.stats === null).length;
  res.json({
    success: true,
    data,
    totals,
    ...(failed > 0 && { warning: `Live stats unavailable for ${failed} of ${data.length} posts` }),
  });
}
