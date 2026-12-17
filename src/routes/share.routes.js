import { Router } from 'express';
import { shareTurf } from '../controllers/share.controller.js';

// Public links that are shared on Facebook and other apps. No login: anyone may open them.
const router = Router();

router.get('/turfs/:id', shareTurf);

export default router;
