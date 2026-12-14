import mongoose from 'mongoose';
import { env } from '../src/config/env.js';
import { connectDB, disconnectDB } from '../src/config/db.js';

export function refuseInProduction() {
  if (env.nodeEnv === 'production') {
    console.error('Refusing to run against NODE_ENV=production.');
    process.exit(1);
  }
}

/** Connects, runs fn, always disconnects; exits non-zero on failure. */
export async function withDB(fn) {
  try {
    await connectDB();
    await fn(mongoose.connection);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
}
