import mongoose from "mongoose";

export const SPORTS = [
  "football",
  "cricket",
  "badminton",
  "tennis",
  "basketball",
  "volleyball",
  "pickleball",
];

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/; // 24h HH:mm

const timeField = (label) => ({
  type: String,
  required: [true, `${label} is required`],
  match: [TIME_REGEX, `${label} must be in 24-hour HH:mm format`],
});

// GeoJSON Point. MongoDB stores coordinates as [longitude, latitude].
const pointSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["Point"], default: "Point" },
    coordinates: {
      type: [Number],
      default: undefined,
      validate: {
        validator: (c) =>
          Array.isArray(c) &&
          c.length === 2 &&
          c[0] >= -180 &&
          c[0] <= 180 &&
          c[1] >= -90 &&
          c[1] <= 90,
        message: "location must have a valid lat (-90..90) and lng (-180..180)",
      },
    },
  },
  { _id: false },
);

const turfSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "owner is required"],
      index: true,
      immutable: true, // ownership cannot be transferred via updates
    },
    name: {
      type: String,
      required: [true, "name is required"],
      trim: true,
      maxlength: 100,
    },
    sports: {
      type: [{ type: String, lowercase: true, trim: true, enum: SPORTS }],
      validate: {
        validator: (s) => Array.isArray(s) && s.length > 0,
        message: "at least one sport is required",
      },
    },
    address: {
      type: String,
      required: [true, "address is required"],
      trim: true,
    },
    city: { type: String, trim: true, index: true },
    location: {
      type: pointSchema,
      required: [
        true,
        "location is required (derived from address by geocoding)",
      ],
    },
    pricePerHour: {
      type: Number,
      required: [true, "pricePerHour is required"],
      min: [0, "pricePerHour cannot be negative"],
    },
    openingTime: timeField("openingTime"),
    closingTime: timeField("closingTime"),
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform: (doc, ret) => {
        // Expose location to clients as { lat, lng } instead of raw GeoJSON.
        if (ret.location?.coordinates) {
          const [lng, lat] = ret.location.coordinates;
          ret.location = { lat, lng };
        }
        return ret;
      },
    },
  },
);

turfSchema.index({ location: "2dsphere" });

// HH:mm strings compare correctly as plain strings.
turfSchema.pre("validate", function () {
  const bothValid =
    TIME_REGEX.test(this.openingTime ?? "") &&
    TIME_REGEX.test(this.closingTime ?? "");
  if (bothValid && this.closingTime <= this.openingTime) {
    this.invalidate("closingTime", "closingTime must be after openingTime");
  }
});

export const Turf = mongoose.model("Turf", turfSchema, "turfs");
