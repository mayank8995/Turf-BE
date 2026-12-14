import { Turf } from "../models/turf.model.js";
import { ApiError } from "../utils/ApiError.js";
import { geocodeAddress } from "../services/geocoding.service.js";

// Fields a client may set. `owner` and `location` are deliberately excluded:
// owner comes from the logged-in user, location comes from geocoding the address.
const EDITABLE_FIELDS = [
  "name",
  "sports",
  "address",
  "city",
  "pricePerHour",
  "openingTime",
  "closingTime",
];

function pickTurfFields(body = {}) {
  const data = {};
  for (const field of EDITABLE_FIELDS) {
    if (body[field] !== undefined) data[field] = body[field];
  }
  // Accept a single `sport` string as a convenience.
  if (data.sports === undefined && body.sport !== undefined)
    data.sports = [body.sport];
  if (typeof data.sports === "string") data.sports = [data.sports];
  return data;
}

// Adds the city to the geocoding query when the address doesn't already mention it.
function buildGeocodeQuery(address, city) {
  if (
    city &&
    !String(address).toLowerCase().includes(String(city).toLowerCase())
  ) {
    return `${address}, ${city}`;
  }
  return address;
}

async function locationFor(address, city) {
  const { lat, lng } = await geocodeAddress(buildGeocodeQuery(address, city));
  return { type: "Point", coordinates: [lng, lat] };
}

async function findOwnedTurf(turfId, userId) {
  const turf = await Turf.findById(turfId);
  if (!turf) throw new ApiError(404, "Turf not found");
  if (!turf.owner.equals(userId)) {
    throw new ApiError(403, "Only the user who added this turf can modify it");
  }
  return turf;
}

export async function listTurfs(req, res) {
  const filter = { isActive: true };
  if (req.query.city) filter.city = req.query.city;
  if (req.query.sport) filter.sports = String(req.query.sport).toLowerCase();
  const turfs = await Turf.find(filter).sort({ createdAt: -1 });
  res.json({ success: true, data: turfs });
}

export async function getTurf(req, res) {
  const turf = await Turf.findById(req.params.id);
  if (!turf) throw new ApiError(404, "Turf not found");
  res.json({ success: true, data: turf });
}

export async function createTurf(req, res) {
  const turf = new Turf({ ...pickTurfFields(req.body), owner: req.user.id });

  // Check the other fields first so we don't call the geocoder for a request that will fail anyway.
  await turf.validate({ pathsToSkip: ["location"] });

  turf.location = await locationFor(turf.address, turf.city);
  await turf.save();
  res.status(201).json({ success: true, data: turf });
}

export async function updateTurf(req, res) {
  const turf = await findOwnedTurf(req.params.id, req.user.id);
  turf.set(pickTurfFields(req.body));

  if (turf.isModified("address") || turf.isModified("city")) {
    if (!turf.address) throw new ApiError(400, "address is required");
    turf.location = await locationFor(turf.address, turf.city);
  }

  // Load-then-save so document validators (e.g. closing after opening) run against the merged result.
  await turf.save();
  res.json({ success: true, data: turf });
}

export async function deleteTurf(req, res) {
  const turf = await findOwnedTurf(req.params.id, req.user.id);
  await turf.deleteOne();
  res.status(204).end();
}
