import { Router } from 'express';
import { register, login } from '../controllers/auth.controller.js';
import { loginLimiter, registerLimiter } from '../middlewares/rateLimit.js';

const router = Router();

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);

export default router;
