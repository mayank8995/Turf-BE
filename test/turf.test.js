// Turf API tests. No real database: every Mongoose call the routes make is mocked,
// and the geocoder (global fetch) is mocked too. Document validation still runs for real.
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.WEATHERAPI_KEY = ''; // Open-Meteo only here; WeatherAPI has its own tests
process.env.GEOCODER_COUNTRY_CODES = '';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { Turf } = await import('../src/models/turf.model.js');
const { signToken } = await import('../src/utils/jwt.js');

// Safety net: any un-mocked DB call fails immediately instead of buffering until a connection appears.
mongoose.set('bufferCommands', false);

const ownerId = new mongoose.Types.ObjectId();
const otherUserId = new mongoose.Types.ObjectId();
const ownerToken = signToken({ _id: ownerId, role: 'user' });
const otherToken = signToken({ _id: otherUserId, role: 'user' });

const PUNE = { lat: 18.5204, lng: 73.8567 };

const validBody = {
  name: 'Green Field Arena',
  sports: ['Football', 'cricket'],
  address: '12 MG Road',
  city: 'Pune',
  pricePerHour: 1200,
  openingTime: '06:00',
  closingTime: '23:00',
};

// Mock helpers ---------------------------------------------------------------

function mockGeocoder(results = [{ lat: String(PUNE.lat), lon: String(PUNE.lng), display_name: 'MG Road, Pune' }]) {
  return mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => results,
  }));
}

function mockSave() {
  // Runs real schema validation, then pretends the write succeeded.
  return mock.method(Turf.prototype, 'save', async function () {
    await this.validate();
    return this;
  });
}

// Builds a document the way Mongoose does when loading from the DB (nothing marked as modified).
function existingTurf(overrides = {}) {
  return Turf.hydrate({
    _id: new mongoose.Types.ObjectId(),
    ...validBody,
    sports: ['football', 'cricket'],
    owner: ownerId,
    location: { type: 'Point', coordinates: [PUNE.lng, PUNE.lat] },
    isActive: true,
    ...overrides,
  });
}

function geocodeQuery(fetchMock, call = 0) {
  return new URL(fetchMock.mock.calls[call].arguments[0]).searchParams.get('q');
}

// Block real network calls by default; tests that need the geocoder replace this with mockGeocoder().
beforeEach(() => {
  mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`Unexpected real network call in test: ${url}`);
  });
});
afterEach(() => mock.restoreAll());

// Tests ----------------------------------------------------------------------

describe('POST /api/v1/turfs', () => {
  it('rejects requests without a token', async () => {
    const save = mockSave();
    const res = await request(app).post('/api/v1/turfs').send(validBody);
    assert.equal(res.status, 401);
    assert.equal(save.mock.callCount(), 0);
  });

  it('rejects an invalid token', async () => {
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', 'Bearer not-a-real-token')
      .send(validBody);
    assert.equal(res.status, 401);
  });

  it('geocodes the address, sets the owner, and saves the turf', async () => {
    const fetchMock = mockGeocoder();
    const save = mockSave();

    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(validBody);

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(geocodeQuery(fetchMock), '12 MG Road, Pune');
    assert.equal(save.mock.callCount(), 1);

    const saved = save.mock.calls[0].this;
    assert.ok(saved.owner.equals(ownerId));
    assert.deepEqual([...saved.location.coordinates], [PUNE.lng, PUNE.lat]);

    assert.equal(res.body.data.owner, String(ownerId));
    assert.deepEqual(res.body.data.location, PUNE);
    assert.deepEqual(res.body.data.sports, ['football', 'cricket']);
  });

  it('does not repeat the city when the address already contains it', async () => {
    const fetchMock = mockGeocoder();
    mockSave();
    await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody, address: '12 MG Road, Pune' });
    assert.equal(geocodeQuery(fetchMock), '12 MG Road, Pune');
  });

  it('ignores client-supplied owner and location', async () => {
    mockGeocoder();
    const save = mockSave();
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody, owner: String(otherUserId), location: { lat: 0, lng: 0 } });

    assert.equal(res.status, 201);
    const saved = save.mock.calls[0].this;
    assert.ok(saved.owner.equals(ownerId));
    assert.deepEqual([...saved.location.coordinates], [PUNE.lng, PUNE.lat]);
  });

  it('returns 422 when the address cannot be geocoded, without saving', async () => {
    mockGeocoder([]);
    const save = mockSave();
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody, address: 'zzzz nowhere', city: undefined });

    assert.equal(res.status, 422);
    assert.match(res.body.message, /Could not find a location/);
    assert.equal(save.mock.callCount(), 0);
  });

  it('returns 502 when the geocoding service errors', async () => {
    mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503, json: async () => ({}) }));
    const save = mockSave();
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(validBody);
    assert.equal(res.status, 502);
    assert.equal(save.mock.callCount(), 0);
  });

  it('returns 502 when the geocoding service is unreachable', async () => {
    mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(validBody);
    assert.equal(res.status, 502);
  });

  it('validates fields before calling the geocoder', async () => {
    const fetchMock = mockGeocoder();
    const save = mockSave();
    const res = await request(app)
      .post('/api/v1/turfs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody, name: '', openingTime: '22:00', closingTime: '06:00' });

    assert.equal(res.status, 400);
    assert.match(res.body.message, /name is required/);
    assert.match(res.body.message, /closingTime must be after openingTime/);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
  });
});

describe('PATCH /api/v1/turfs/:id', () => {
  let turf;
  beforeEach(() => {
    turf = existingTurf();
    mock.method(Turf, 'findById', async (id) => (String(id) === String(turf._id) ? turf : null));
  });

  it('lets the owner edit, without re-geocoding when the address is unchanged', async () => {
    const fetchMock = mockGeocoder();
    const save = mockSave();
    const res = await request(app)
      .patch(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ pricePerHour: 1500 });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.pricePerHour, 1500);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 1);
  });

  it('re-geocodes when the owner changes the address', async () => {
    const fetchMock = mockGeocoder([{ lat: '18.5600', lon: '73.8000', display_name: 'Baner, Pune' }]);
    mockSave();
    const res = await request(app)
      .patch(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ address: '5 Baner Road' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(geocodeQuery(fetchMock), '5 Baner Road, Pune');
    assert.deepEqual(res.body.data.location, { lat: 18.56, lng: 73.8 });
  });

  it('forbids a different user from editing', async () => {
    const save = mockSave();
    const res = await request(app)
      .patch(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ pricePerHour: 1 });

    assert.equal(res.status, 403);
    assert.equal(save.mock.callCount(), 0);
    assert.equal(turf.pricePerHour, validBody.pricePerHour);
  });

  it('requires authentication', async () => {
    const res = await request(app).patch(`/api/v1/turfs/${turf._id}`).send({ pricePerHour: 1 });
    assert.equal(res.status, 401);
  });

  it('does not allow transferring ownership', async () => {
    const fetchMock = mockGeocoder();
    mockSave();
    const res = await request(app)
      .patch(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ owner: String(otherUserId), name: 'Renamed' });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.name, 'Renamed');
    assert.equal(res.body.data.owner, String(ownerId));
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it('runs validation on the merged document', async () => {
    const save = mockSave();
    const res = await request(app)
      .patch(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ closingTime: '05:00' });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /closingTime must be after openingTime/);
    assert.equal(save.mock.callCount(), 1); // save was attempted but validation rejected it
  });

  it('returns 404 for an unknown turf', async () => {
    const res = await request(app)
      .patch(`/api/v1/turfs/${new mongoose.Types.ObjectId()}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ pricePerHour: 1 });
    assert.equal(res.status, 404);
  });
});

describe('DELETE /api/v1/turfs/:id', () => {
  let turf;
  let deleteOne;
  beforeEach(() => {
    turf = existingTurf();
    mock.method(Turf, 'findById', async () => turf);
    deleteOne = mock.method(Turf.prototype, 'deleteOne', async () => ({ deletedCount: 1 }));
  });

  it('lets the owner delete', async () => {
    const res = await request(app)
      .delete(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    assert.equal(res.status, 204);
    assert.equal(deleteOne.mock.callCount(), 1);
  });

  it('forbids a different user from deleting', async () => {
    const res = await request(app)
      .delete(`/api/v1/turfs/${turf._id}`)
      .set('Authorization', `Bearer ${otherToken}`);
    assert.equal(res.status, 403);
    assert.equal(deleteOne.mock.callCount(), 0);
  });
});
