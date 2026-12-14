import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://mocked-in-tests/none';
process.env.JWT_SECRET = 'test-secret';

const { normalizeTimezone } = await import('../src/config/env.js');

describe('normalizeTimezone', () => {
  it('fixes spellings that Open-Meteo would reject', () => {
    // Open-Meteo returns HTTP 400 "Invalid timezone" for anything but the canonical spelling.
    assert.equal(normalizeTimezone('asia/kolkata'), 'Asia/Kolkata');
    assert.equal(normalizeTimezone('ASIA/KOLKATA'), 'Asia/Kolkata');
    assert.equal(normalizeTimezone('  Asia/Kolkata  '), 'Asia/Kolkata');
    assert.equal(normalizeTimezone('america/new_york'), 'America/New_York');
    assert.equal(normalizeTimezone('utc'), 'UTC');
  });

  it('keeps correctly spelled zones unchanged', () => {
    for (const tz of ['Asia/Kolkata', 'Europe/London', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) {
      assert.equal(normalizeTimezone(tz), tz);
    }
  });

  it('rejects invalid zones at startup', () => {
    assert.throws(() => normalizeTimezone('Not/AZone'), /APP_TIMEZONE "Not\/AZone" is not a valid IANA timezone/);
    assert.throws(() => normalizeTimezone(''), /not a valid IANA timezone/);
  });
});
