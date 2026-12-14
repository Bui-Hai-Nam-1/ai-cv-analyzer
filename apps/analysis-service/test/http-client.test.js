const test = require('node:test');
const assert = require('node:assert/strict');
const { CircuitBreaker, createHttpClient } = require('../src/http-client');

const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('a 4xx business error is passed through and not retried', async () => {
  let calls = 0;
  const client = createHttpClient({ retries: 2, backoffMs: 1, fetchImpl: async () => { calls++; return json(404, { error: 'CV_NOT_FOUND' }); } });
  await assert.rejects(client.getJson('http://cv/cvs/9'), error => error.status === 404 && error.upstreamError === 'CV_NOT_FOUND');
  assert.equal(calls, 1);
});

test('a refused connection is retried and then reported as 503', async () => {
  let calls = 0;
  const client = createHttpClient({ retries: 1, backoffMs: 1, fetchImpl: async () => { calls++; throw new TypeError('fetch failed'); } });
  await assert.rejects(client.getJson('http://cv/cvs/1'), error => error.status === 503 && error.message === 'UPSTREAM_UNAVAILABLE');
  assert.equal(calls, 2);
});

test('a slow dependency is aborted and reported as 504', async () => {
  const hang = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const client = createHttpClient({ timeoutMs: 20, retries: 1, backoffMs: 1, fetchImpl: hang });
  const started = Date.now();
  await assert.rejects(client.getJson('http://jd/jds/1'), error => error.status === 504);
  assert.ok(Date.now() - started < 500);
});

test('a transient failure succeeds on retry', async () => {
  let calls = 0;
  const client = createHttpClient({ retries: 1, backoffMs: 1, fetchImpl: async () => (++calls === 1 ? json(500, {}) : json(200, { id: 1 })) });
  assert.deepEqual(await client.getJson('http://cv/cvs/1'), { id: 1 });
});

test('the circuit opens after repeated failures and fails fast', async () => {
  let calls = 0;
  const client = createHttpClient({
    retries: 0,
    fetchImpl: async () => { calls++; throw new TypeError('fetch failed'); },
    breakerOptions: { failureThreshold: 2, resetTimeoutMs: 60000 }
  });
  await assert.rejects(client.getJson('http://cv/cvs/1'));
  await assert.rejects(client.getJson('http://cv/cvs/1'));
  await assert.rejects(client.getJson('http://cv/cvs/1'), error => error.code === 'CIRCUIT_OPEN' && error.status === 503);
  assert.equal(calls, 2);
  assert.equal(client.breakers()[0].state, 'OPEN');
});

test('a half-open circuit closes after one successful trial call', () => {
  let now = 0;
  const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 100, now: () => now });
  breaker.onFailure();
  assert.equal(breaker.allowRequest(), false);
  now = 150;
  assert.equal(breaker.allowRequest(), true);
  assert.equal(breaker.allowRequest(), false);
  breaker.onSuccess();
  assert.equal(breaker.state, 'CLOSED');
});
