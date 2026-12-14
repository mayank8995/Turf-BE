import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { listMyBookings, getRefundQuote, cancelBooking } from '../controllers/booking.controller.js';
import { writeLimiter } from '../middlewares/rateLimit.js';

const router = Router();

router.use(requireAuth);
router.get('/', listMyBookings);
router.get('/:id/refund-quote', getRefundQuote);
router.post('/:id/cancel', writeLimiter, cancelBooking);

export default router;
