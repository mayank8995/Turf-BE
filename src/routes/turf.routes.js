import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { writeLimiter } from '../middlewares/rateLimit.js';
import {
  listTurfs,
  getTurf,
  createTurf,
  updateTurf,
  deleteTurf,
} from '../controllers/turf.controller.js';
import { getSlots, createBooking } from '../controllers/slot.controller.js';
import { promoteTurf, listPromotions } from '../controllers/promotion.controller.js';

const router = Router();

router.route('/').get(listTurfs).post(requireAuth, writeLimiter, createTurf);
router
  .route('/:id')
  .get(getTurf)
  .patch(requireAuth, writeLimiter, updateTurf)
  .delete(requireAuth, writeLimiter, deleteTurf);

router.get('/:id/slots', getSlots);
router.post('/:id/bookings', requireAuth, writeLimiter, createBooking);

// Facebook Page promotion (Meta Graph API), turf owner only
router.post('/:id/promote', requireAuth, writeLimiter, promoteTurf);
router.get('/:id/promotions', requireAuth, listPromotions);

export default router;
