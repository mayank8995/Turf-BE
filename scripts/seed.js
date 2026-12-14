// Seeds dummy users, turfs and bookings.
//   npm run seed            add seed data (aborts if it is already there)
//   npm run seed -- --fresh delete ALL users, turfs and bookings first, then seed
import { env } from '../src/config/env.js';
import { User } from '../src/models/user.model.js';
import { Turf } from '../src/models/turf.model.js';
import { Booking } from '../src/models/booking.model.js';
import { computeRefund } from '../src/services/refund.service.js';
import { generateSlots, nowInTimezone, toMinutes } from '../src/utils/time.js';
import { refuseInProduction, withDB } from './_db.js';
import { SEED_PASSWORD, users as userSeeds, turfs as turfSeeds } from './seed-data.js';

const fresh = process.argv.includes('--fresh');

// Deterministic pseudo-random numbers so every seed run produces the same shape of data.
function rng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}
const random = rng();
const pick = (arr) => arr[Math.floor(random() * arr.length)];

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function buildBookings(turfs, players) {
  const now = nowInTimezone(env.timezone);
  const bookings = [];
  const taken = new Set();

  for (const turf of turfs.filter((t) => t.isActive)) {
    const slots = generateSlots(turf.openingTime, turf.closingTime);

    // Day -1: completed games. Days 0..6: upcoming bookings.
    for (let dayOffset = -1; dayOffset <= 6; dayOffset++) {
      const date = addDays(now.date, dayOffset);
      const count = 2 + Math.floor(random() * 3); // 2–4 bookings per turf per day

      for (let i = 0; i < count; i++) {
        const slot = pick(slots);
        const key = `${turf._id}|${date}|${slot.startTime}`;
        const isPast = dayOffset < 0 || (dayOffset === 0 && toMinutes(slot.startTime) <= now.minutes);
        if (taken.has(key) || (dayOffset === 0 && isPast)) continue;
        taken.add(key);

        const rainChance = Math.floor(random() * 100);
        const booking = {
          turf: turf._id,
          user: pick(players)._id,
          date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          amount: turf.pricePerHour,
          status: isPast ? 'completed' : 'confirmed',
          weatherAtBooking: { available: true, rainChance, checkedAt: new Date() },
          rainRiskAcknowledged: rainChance > env.booking.rainWarningThreshold,
        };

        // Cancel roughly 1 in 6 upcoming bookings, with a simulated refund.
        if (!isPast && random() < 1 / 6) {
          const minutesUntilStart = dayOffset * 1440 + toMinutes(slot.startTime) - now.minutes;
          const refund = computeRefund({ amount: booking.amount, minutesUntilStart, rainChance });
          booking.status = 'cancelled';
          booking.cancelledAt = new Date();
          booking.refund = {
            ...refund,
            rainChance,
            status: 'simulated',
            processedAt: new Date(),
          };
          taken.delete(key); // a cancelled slot is free again
        }
        bookings.push(booking);
      }
    }
  }
  return bookings;
}

refuseInProduction();

await withDB(async (conn) => {
  console.log(`Seeding ${conn.name} on ${conn.host}${fresh ? ' (fresh)' : ''}`);

  if (fresh) {
    const [u, t, b] = await Promise.all([User.deleteMany({}), Turf.deleteMany({}), Booking.deleteMany({})]);
    console.log(`Cleared ${u.deletedCount} users, ${t.deletedCount} turfs, ${b.deletedCount} bookings`);
  } else if (await User.exists({ email: { $in: userSeeds.map((u) => u.email) } })) {
    throw new Error('Seed data already exists. Run "npm run seed -- --fresh" to wipe and reseed.');
  }

  // Make sure indexes (unique email, unique slot, 2dsphere) exist before inserting.
  await Promise.all([User.init(), Turf.init(), Booking.init()]);

  // Users are saved one by one so the pre-save hook hashes their passwords.
  const userByKey = {};
  for (const { key, ...data } of userSeeds) {
    userByKey[key] = await new User({ ...data, password: SEED_PASSWORD }).save();
  }

  const turfs = await Turf.insertMany(
    turfSeeds.map(({ owner, lat, lng, ...data }) => ({
      ...data,
      owner: userByKey[owner]._id,
      location: { type: 'Point', coordinates: [lng, lat] },
    }))
  );

  const players = userSeeds.filter((u) => u.role === 'user').map((u) => userByKey[u.key]);
  const bookings = await Booking.insertMany(buildBookings(turfs, players));

  const byStatus = bookings.reduce((acc, b) => ({ ...acc, [b.status]: (acc[b.status] ?? 0) + 1 }), {});
  console.log(`Inserted ${Object.keys(userByKey).length} users, ${turfs.length} turfs, ${bookings.length} bookings`, byStatus);
  console.log('\nLog in with any of these (password: %s):', SEED_PASSWORD);
  for (const u of userSeeds) console.log(`  ${u.role.padEnd(5)}  ${u.email}`);
});
