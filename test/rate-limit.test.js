// API rate limiting. No real DB. Small limits so they are quick to hit.
import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';
process.env.TRUST_PROXY = '1'; // as on Render: client IP comes from X-Forwarded-For
process.env.RATE_LIMIT_MAX = '5';
process.env.LOGIN_RATE_LIMIT_MAX = '3';
process.env.REGISTER_RATE_LIMIT_MAX = '2';
process.env.WRITE_RATE_LIMIT_MAX = '2';

const { default: request } = await import('supertest');
const { default: mongoose } = await import('mongoose');
const { default: app } = await import('../src/app.js');
const { User } = await import('../src/models/user.model.js');
const { Booking } = await import('../src/models/booking.model.js');
const { signToken } = await import('../src/utils/jwt.js');

mongoose.set('bufferCommands', false);
afterEach(() => mock.restoreAll());

// Each test uses its own client IP so counters don't leak between tests.
let ipCounter = 0;
const newIp = () => `203.0.113.${++ipCounter}`;
const from = (ip, req) => req.set('X-Forwarded-For', ip);

function assertRateLimited(res) {
  assert.equal(res.status, 429);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'RATE_LIMITED');
  assert.ok(res.body.details.retryAfterSeconds > 0);
  assert.ok(Number(res.headers['retry-after']) > 0);
}

describe('global API limit (per IP)', () => {
  it('allows RATE_LIMIT_MAX requests, then returns 429', async () => {
    const ip = newIp();
    for (let i = 0; i < 5; i++) {
      const res = await from(ip, request(app).get('/api/v1/nope'));
      assert.equal(res.status, 404, `request ${i + 1}`);
      assert.ok(res.headers.ratelimit, 'sends RateLimit header');
    }
    assertRateLimited(await from(ip, request(app).get('/api/v1/nope')));
  });

  it('counts each client IP separately', async () => {
    const ip = newIp();
    for (let i = 0; i < 6; i++) await from(ip, request(app).get('/api/v1/nope'));
    assert.equal((await from(newIp(), request(app).get('/api/v1/nope'))).status, 404);
  });

  it('never limits the health check', async () => {
    const ip = newIp();
    for (let i = 0; i < 8; i++) {
      assert.equal((await from(ip, request(app).get('/api/v1/health'))).status, 200);
    }
  });
});

describe('login limit (failed attempts per IP)', () => {
  it('blocks after LOGIN_RATE_LIMIT_MAX failed logins', async () => {
    mock.method(User, 'findOne', () => ({ select: async () => null })); // unknown user → 401
    const ip = newIp();
    const login = () =>
      from(ip, request(app).post('/api/v1/auth/login').send({ email: 'x@turf.test', password: 'wrong-password' }));

    for (let i = 0; i < 3; i++) assert.equal((await login()).status, 401);
    const res = await login();
    assertRateLimited(res);
    assert.match(res.body.message, /failed login attempts/);
  });

  it('does not count successful logins', async () => {
    const user = User.hydrate({ _id: new mongoose.Types.ObjectId(), name: 'A', email: 'a@turf.test', role: 'user' });
    user.comparePassword = async () => true;
    mock.method(User, 'findOne', () => ({ select: async () => user }));
    const ip = newIp();
    for (let i = 0; i < 4; i++) {
      const res = await from(ip, request(app).post('/api/v1/auth/login').send({ email: 'a@turf.test', password: 'x' }));
      assert.equal(res.status, 200, `login ${i + 1}`);
    }
  });
});

describe('register limit (per IP)', () => {
  it('blocks after REGISTER_RATE_LIMIT_MAX sign-ups', async () => {
    mock.method(User.prototype, 'save', async function () {
      return this;
    });
    const ip = newIp();
    const register = (n) =>
      from(
        ip,
        request(app)
          .post('/api/v1/auth/register')
          .send({ name: 'P', email: `p${n}@turf.test`, password: 'Password@123' })
      );
    assert.equal((await register(1)).status, 201);
    assert.equal((await register(2)).status, 201);
    assertRateLimited(await register(3));
  });
});

describe('write limit (per logged-in user)', () => {
  const cancel = (ip, token) =>
    from(
      ip,
      request(app)
        .post(`/api/v1/bookings/${new mongoose.Types.ObjectId()}/cancel`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedRefundAmount: 100 })
    );

  it('limits each user separately, even from the same IP', async () => {
    mock.method(Booking, 'findById', async () => null); // → 404, but the attempt still counts
    const ip = newIp();
    const alice = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });
    const bob = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });

    assert.equal((await cancel(ip, alice)).status, 404);
    assert.equal((await cancel(ip, alice)).status, 404);
    assertRateLimited(await cancel(ip, alice));

    assert.equal((await cancel(ip, bob)).status, 404);
  });

  it('follows the user across IPs', async () => {
    mock.method(Booking, 'findById', async () => null);
    const carol = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });
    await cancel(newIp(), carol);
    await cancel(newIp(), carol);
    assertRateLimited(await cancel(newIp(), carol));
  });

  it('does not apply to reads', async () => {
    mock.method(Booking, 'find', () => ({ sort: async () => [] }));
    const dave = signToken({ _id: new mongoose.Types.ObjectId(), role: 'user' });
    const ip = newIp();
    for (let i = 0; i < 4; i++) {
      const res = await from(ip, request(app).get('/api/v1/bookings').set('Authorization', `Bearer ${dave}`));
      assert.equal(res.status, 200);
    }
  });
});
