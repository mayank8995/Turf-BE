import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  listTurfs,
  getTurf,
  createTurf,
  updateTurf,
  deleteTurf,
} from '../controllers/turf.controller.js';
import { getSlots, createBooking } from '../controllers/slot.controller.js';

const router = Router();

router.route('/').get(listTurfs).post(requireAuth, createTurf);
router
  .route('/:id')
  .get(getTurf)
  .patch(requireAuth, updateTurf)
  .delete(requireAuth, deleteTurf);

router.get('/:id/slots', getSlots);
router.post('/:id/bookings', requireAuth, createBooking);

export default router;
