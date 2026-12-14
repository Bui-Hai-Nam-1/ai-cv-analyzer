const test = require('node:test');
const assert = require('node:assert/strict');
const { bodySizeLimit, checkServices, rateLimit } = require('../src/policies');

function fakeRes() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('rate limit returns 429 after the limit within one window', () => {
  let now = 0;
  const limiter = rateLimit({ limit: 2, windowMs: 1000, now: () => now });
  const req = { ip: '1.2.3.4', socket: {} };
  let passed = 0;
  for (let i = 0; i < 3; i++) limiter(req, fakeRes(), () => passed++);
  assert.equal(passed, 2);
  const res = fakeRes();
  limiter(req, res, () => passed++);
  assert.equal(res.statusCode, 429);
  now = 1000;
  limiter(req, fakeRes(), () => passed++);
  assert.equal(passed, 3);
});

test('body size limit rejects oversized requests with 413', () => {
  const res = fakeRes();
  let passed = false;
  bodySizeLimit({ maxBytes: 10 })({ get: () => '11' }, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 413);
});

test('service health report marks an unreachable service as unavailable', async () => {
  const report = await checkServices({ a: 'http://a', b: 'http://b' }, {
    fetchImpl: async url => {
      if (url.startsWith('http://b')) throw new TypeError('fetch failed');
      return { ok: true, status: 200 };
    }
  });
  assert.equal(report.status, 'degraded');
  assert.equal(report.services.a.status, 'ok');
  assert.equal(report.services.b.status, 'unavailable');
});
