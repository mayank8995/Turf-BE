import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';

// Counters live in memory, per server instance (they reset on restart, and each instance
// counts separately). Fine for a single instance; use a shared store (e.g. Redis) to scale out.

function limiter({ windowMs, limit }, options = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8', // RateLimit / RateLimit-Policy headers
    legacyHeaders: false,
    skip: () => !env.rateLimit.enabled,
    handler: (req, res, next, opts) => {
      const retryAfterSeconds = Math.max(1, Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000));
      res.set('Retry-After', String(retryAfterSeconds));
      res.status(opts.statusCode).json({
        success: false,
        message: options.message ?? 'Too many requests. Please try again later.',
        code: 'RATE_LIMITED',
        details: { retryAfterSeconds },
      });
    },
    ...options,
  });
}

/** Every API request, per IP. Health checks are exempt so the host's probes never get throttled. */
export const apiLimiter = limiter(env.rateLimit.global, {
  skip: (req) => !env.rateLimit.enabled || req.path === '/health',
});

/** Login: only failed attempts count, per IP, to slow down password guessing. */
export const loginLimiter = limiter(env.rateLimit.login, {
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Please try again later.',
});

/** Account creation, per IP. */
export const registerLimiter = limiter(env.rateLimit.register, {
  message: 'Too many accounts created from this IP. Please try again later.',
});

/** Bookings, cancellations and turf changes, per logged-in user. Use after requireAuth. */
export const writeLimiter = limiter(env.rateLimit.writes, {
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`),
  message: 'Too many changes in a short time. Please slow down and try again shortly.',
});
