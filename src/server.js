import app from './app.js';
import { env } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { Booking } from './models/booking.model.js';

// Double-booking protection depends on this unique index, so make sure it exists before
// serving traffic. syncIndexes also drops stale indexes (e.g. an older non-unique one on the
// same fields) that would otherwise stop it from being created.
async function ensureBookingIndexes() {
  await Booking.syncIndexes();
  // Match on what the index does, not its name: an equivalent index created earlier under
  // MongoDB's default name (turf_1_date_1_startTime_1) protects the slot just as well, and
  // syncIndexes treats it as the same index so it won't rename it.
  const indexes = await Booking.listIndexes();
  if (!indexes.some(isSlotUniqueIndex)) {
    throw new Error(
      'Missing unique booking index on { turf, date, startTime }; double bookings would be possible'
    );
  }
}

function isSlotUniqueIndex(index) {
  const keys = Object.entries(index.key ?? {});
  return (
    index.unique === true &&
    keys.length === 3 &&
    keys.every(([field, dir], i) => field === ['turf', 'date', 'startTime'][i] && dir === 1) &&
    Boolean(index.partialFilterExpression?.status)
  );
}

async function start() {
  try {
    await connectDB();
    await ensureBookingIndexes();
    const server = app.listen(env.port, () => {
      console.log(`Server running on http://localhost:${env.port} (${env.nodeEnv})`);
    });

    const shutdown = async (signal) => {
      console.log(`${signal} received, shutting down...`);
      server.close(async () => {
        await disconnectDB();
        process.exit(0);
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

start();
