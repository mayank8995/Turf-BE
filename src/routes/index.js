import { Router } from 'express';
import mongoose from 'mongoose';
import authRoutes from './auth.routes.js';
import turfRoutes from './turf.routes.js';
import bookingRoutes from './booking.routes.js';
import shareRoutes from './share.routes.js';

const router = Router();

router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    uptime: process.uptime(),
  });
});

router.use('/auth', authRoutes);
router.use('/turfs', turfRoutes);
router.use('/bookings', bookingRoutes);
router.use('/share', shareRoutes);

export default router;
