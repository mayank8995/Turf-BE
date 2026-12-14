import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';

  if (err instanceof mongoose.Error.ValidationError) {
    statusCode = 400;
    message = Object.values(err.errors).map((e) => e.message).join(', ');
  } else if (err instanceof mongoose.Error.CastError) {
    statusCode = 400;
    message = `Invalid ${err.path}: ${err.value}`;
  } else if (err.code === 11000) {
    statusCode = 409;
    message = `Duplicate value for: ${Object.keys(err.keyValue ?? {}).join(', ')}`;
  }

  const isApiError = err instanceof ApiError;

  if (statusCode >= 500 && env.nodeEnv !== 'test') console.error(err);

  res.status(statusCode).json({
    success: false,
    message,
    ...(isApiError && err.code && { code: err.code }),
    ...(isApiError && err.details && { details: err.details }),
    ...(env.nodeEnv === 'development' && statusCode >= 500 && { stack: err.stack }),
  });
}
