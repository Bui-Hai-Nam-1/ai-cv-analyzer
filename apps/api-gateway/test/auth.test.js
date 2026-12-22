const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createAuth, parseUsers } = require('../src/auth');

const config = { enabled: true, secret: 'test-secret', expiresIn: '1h', issuer: 'careerlens-gateway', users: parseUsers('admin:admin123:admin') };

async function withApp(run, cfg = config) {
  const auth = createAuth(cfg);
  const app = express();
  app.post('/auth/login', express.json(), auth.login);
  app.get('/auth/me', auth.me);
  app.get('/api/ping', auth.requireAuth, (req, res) => res.json({ user: req.user, forwarded: req.headers['x-user-id'] }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await run(base, auth); } finally { server.close(); }
}

const login = (base, body) => fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('login with valid credentials returns a signed HS256 Bearer token', () => withApp(async base => {
  const res = await login(base, { username: 'admin', password: 'admin123' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null, 'API clients get no cookie unless they ask');
  const body = await res.json();
  assert.equal(body.tokenType, 'Bearer');
  const claims = jwt.verify(body.accessToken, 'test-secret', { issuer: 'careerlens-gateway' });
  assert.equal(claims.sub, 'admin');
  assert.equal(claims.role, 'admin');
}));

test('the web UI asks for an HttpOnly cookie with setCookie: true', () => withApp(async base => {
  const res = await login(base, { username: 'admin', password: 'admin123', setCookie: true });
  assert.match(res.headers.get('set-cookie'), /careerlens_token=.*HttpOnly; SameSite=Strict/);
}));

test('login with a wrong password returns 401 INVALID_CREDENTIALS', () => withApp(async base => {
  const res = await login(base, { username: 'admin', password: 'wrong' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'INVALID_CREDENTIALS');
}));

test('a protected route without a token returns 401 UNAUTHORIZED', () => withApp(async base => {
  const res = await fetch(`${base}/api/ping`);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'UNAUTHORIZED');
  assert.equal(res.headers.get('www-authenticate'), 'Bearer');
}));

test('a valid Bearer token passes and the user is forwarded as X-User-Id', () => withApp(async (base, auth) => {
  const token = auth.issue({ username: 'admin', role: 'admin' });
  const res = await fetch(`${base}/api/ping`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { username: 'admin', role: 'admin' }, forwarded: 'admin' });
}));

test('the HttpOnly cookie is accepted (web UI, file downloads)', () => withApp(async (base, auth) => {
  const token = auth.issue({ username: 'admin', role: 'admin' });
  const res = await fetch(`${base}/api/ping`, { headers: { Cookie: `careerlens_token=${token}` } });
  assert.equal(res.status, 200);
}));

test('a tampered or foreign-signed token returns 401 INVALID_TOKEN', () => withApp(async base => {
  const forged = jwt.sign({ sub: 'admin', role: 'admin' }, 'another-secret', { issuer: 'careerlens-gateway' });
  const res = await fetch(`${base}/api/ping`, { headers: { Authorization: `Bearer ${forged}` } });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'INVALID_TOKEN');
}));

test('an expired token returns 401 TOKEN_EXPIRED', () => withApp(async base => {
  const expired = jwt.sign({ sub: 'admin', role: 'admin', exp: Math.floor(Date.now() / 1000) - 10 }, 'test-secret', { issuer: 'careerlens-gateway' });
  const res = await fetch(`${base}/api/ping`, { headers: { Authorization: `Bearer ${expired}` } });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'TOKEN_EXPIRED');
}));

test('AUTH_ENABLED=false lets requests through (local debugging only)', () => withApp(async base => {
  const res = await fetch(`${base}/api/ping`);
  assert.equal(res.status, 200);
}, { ...config, enabled: false }));
