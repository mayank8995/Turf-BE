// Deletes ALL users, turfs and bookings.  npm run db:clear -- --yes
import { User } from '../src/models/user.model.js';
import { Turf } from '../src/models/turf.model.js';
import { Booking } from '../src/models/booking.model.js';
import { refuseInProduction, withDB } from './_db.js';

refuseInProduction();

if (!process.argv.includes('--yes')) {
  console.error('This deletes ALL users, turfs and bookings. Re-run with --yes to confirm:\n  npm run db:clear -- --yes');
  process.exit(1);
}

await withDB(async (conn) => {
  const [u, t, b] = await Promise.all([User.deleteMany({}), Turf.deleteMany({}), Booking.deleteMany({})]);
  console.log(`Cleared ${conn.name}: ${u.deletedCount} users, ${t.deletedCount} turfs, ${b.deletedCount} bookings`);
});
