import mongoose from 'mongoose';

export const ACTIVE_BOOKING_STATUSES = ['pending', 'confirmed'];

const bookingSchema = new mongoose.Schema(
  {
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // local date, YYYY-MM-DD
    startTime: { type: String, required: true }, // HH:mm, local
    endTime: { type: String, required: true }, // HH:mm, local
    amount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'cancelled', 'completed'],
      default: 'confirmed',
    },
    // Forecast snapshot at booking time (null = weather was unavailable). Kept for rain refunds.
    weatherAtBooking: {
      available: { type: Boolean, default: false },
      rainChance: { type: Number, min: 0, max: 100, default: null },
      checkedAt: { type: Date },
    },
    rainRiskAcknowledged: { type: Boolean, default: false },
    cancelledAt: { type: Date },
    // Set on cancellation. Payments are not integrated yet, so refunds are only simulated.
    refund: {
      percent: { type: Number, min: 0, max: 100 },
      amount: { type: Number, min: 0 },
      reason: { type: String, enum: ['EARLY_CANCELLATION', 'RAIN_CHECK', 'LATE_CANCELLATION'] },
      rainChance: { type: Number, min: 0, max: 100, default: null },
      status: { type: String, enum: ['simulated'] },
      processedAt: { type: Date },
    },
  },
  { timestamps: true, toJSON: { versionKey: false } }
);

// One active booking per turf slot, enforced by MongoDB itself. This is what stops two users
// who click "Book" at the same moment: both may pass the app-level check, but only one insert
// can succeed; the other gets a duplicate-key error (11000) which the controller turns into 409.
// Cancelled bookings are excluded, so a cancelled slot can be booked again.
// Uses MongoDB's default index name (turf_1_date_1_startTime_1). A custom name would clash with
// databases that already have this index under the default name (IndexOptionsConflict).
bookingSchema.index(
  { turf: 1, date: 1, startTime: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ACTIVE_BOOKING_STATUSES } },
  }
);

export const Booking = mongoose.model('Booking', bookingSchema);
