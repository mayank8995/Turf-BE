import mongoose from 'mongoose';

// One Facebook Page post that advertised a turf's free slots for one date.
// Engagement (reactions, comments, views) is not stored: it changes all the time, so it is
// read live from the Graph API when promotions are listed.
const promotionSchema = new mongoose.Schema(
  {
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the day being promoted
    // Free slots at the time of posting, with the rain chance shown in the post.
    slots: [
      {
        _id: false,
        startTime: String,
        endTime: String,
        rainChance: { type: Number, default: null },
      },
    ],
    message: { type: String, required: true },
    link: String,
    facebook: {
      postId: { type: String, required: true },
      permalinkUrl: String,
    },
  },
  { timestamps: true, toJSON: { versionKey: false } }
);

promotionSchema.index({ turf: 1, createdAt: -1 });

export const Promotion = mongoose.model('Promotion', promotionSchema);
