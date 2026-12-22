#!/usr/bin/env node
// Fault-injection experiments for the report (requirement 8).
//
//   node scripts/fault-test.js before   # resilience disabled: no timeout, no retry, no breaker, no reconcile
//   node scripts/fault-test.js after    # default configuration
//
// Prerequisite: `docker compose up -d --build` is running. Results are printed and
// written to docs/fault-results-<mode>.md. Node.js 18+ is required (global fetch).
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const mode = process.argv[2] === 'before' ? 'before' : 'after';
const base = process.env.GATEWAY_URL || 'http://localhost:8080';
const root = path.resolve(__dirname, '..');
const CLIENT_CAP_MS = Number(process.env.CLIENT_CAP_MS || 60000);
const rows = [];
let token = null; // JWT from POST /auth/login; every /api/* call needs it

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const compose = (args, env = {}) => execSync(`docker compose ${args}`, {
  cwd: root, stdio: 'pipe', env: { ...process.env, ...env }
}).toString();

async function call(method, url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_CAP_MS);
  const started = Date.now();
  try {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token && url.startsWith('/api/') ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, ms: Date.now() - started, data };
  } catch (error) {
    return { status: error.name === 'AbortError' ? `hang>${CLIENT_CAP_MS / 1000}s` : 'ERR', ms: Date.now() - started, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function waitHealthy(timeoutMs = 90000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await call('GET', '/health/services');
    if (result.status === 200) return;
    await sleep(1000);
  }
  throw new Error('Services did not become healthy');
}

function record(scenario, step, result, note = '') {
  const row = { scenario, step, status: result.status, ms: result.ms, error: result.data?.error || '', state: result.data?.status || '', note };
  rows.push(row);
  console.log(`[${scenario}] ${step}: HTTP ${row.status} in ${row.ms} ms ${row.error} ${row.state} ${note}`);
}

async function main() {
  const env = mode === 'before'
    ? { HTTP_TIMEOUT_MS: '0', HTTP_RETRIES: '0', CB_FAILURE_THRESHOLD: '1000000', RECONCILE_INTERVAL_MS: '0' }
    : {};
  console.log(`Mode: ${mode}. Recreating analysis-service with ${JSON.stringify(env)}`);
  compose('up -d --force-recreate analysis-service', env);
  await waitHealthy();
  const login = await call('POST', '/auth/login', { username: process.env.AUTH_USER || 'admin', password: process.env.AUTH_PASSWORD || 'admin123' });
  if (login.status !== 200) throw new Error(`Login failed: HTTP ${login.status}`);
  token = login.data.accessToken;

  const cv = await call('POST', '/api/cvs', { name: 'Fault test CV', content: 'Back End Developer. Node.js, PostgreSQL, Docker, REST API, Git. 2 years experience.' });
  const jd = await call('POST', '/api/jds', { title: 'Backend Developer', content: 'Requirements: Node.js, PostgreSQL, Docker\nNice to have: Kubernetes' });
  if (cv.status !== 201 || jd.status !== 201) throw new Error('Could not create test CV/JD');
  const ids = { cvId: cv.data.id, jdId: jd.data.id };

  // Baseline
  for (let i = 1; i <= 3; i++) record('0. Baseline', `POST /api/analyses #${i}`, await call('POST', '/api/analyses', ids));

  // Scenario 1: JD Service is down.
  compose('stop jd-service');
  const pending = await call('POST', '/api/analyses', ids);
  record('1. JD Service stopped', 'POST /api/analyses', pending);
  for (let i = 2; i <= 5; i++) {
    record('1. JD Service stopped', `POST /api/analyses #${i}`, await call('POST', '/api/analyses', ids),
      mode === 'after' ? 'circuit breaker opens after 3 failures' : '');
  }
  compose('start jd-service');
  await waitHealthy();
  const recoveryStart = Date.now();
  let finalState = 'PENDING';
  if (pending.data?.analysisId) {
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      const current = await call('GET', `/api/analyses/${pending.data.analysisId}`);
      finalState = current.data?.status;
      if (finalState !== 'PENDING') break;
      await sleep(2000);
    }
  }
  rows.push({
    scenario: '1. JD Service stopped', step: `Analysis #${pending.data?.analysisId} after JD Service restarts`,
    status: finalState, ms: finalState === 'PENDING' ? '> 75000 (stuck)' : Date.now() - recoveryStart, error: '', state: finalState,
    note: mode === 'after' ? 'background reconcile' : 'no reconcile'
  });
  console.log(`[1] PENDING analysis ended as ${finalState}`);
  await sleep(mode === 'after' ? 11000 : 0); // let the breaker reach HALF_OPEN

  // Scenario 2: CV Service hangs (container paused = slow/unresponsive dependency).
  compose('pause cv-service');
  for (let i = 1; i <= 4; i++) record('2. CV Service hangs (paused)', `POST /api/analyses #${i}`, await call('POST', '/api/analyses', ids));
  compose('unpause cv-service');
  await waitHealthy();

  // Scenario 3: Analysis Service is down; the gateway must answer quickly.
  compose('stop analysis-service');
  record('3. Analysis Service stopped', 'POST /api/analyses', await call('POST', '/api/analyses', ids));
  record('3. Analysis Service stopped', 'GET /api/cvs (other services keep working)', await call('GET', '/api/cvs'));
  compose('start analysis-service', env);
  await waitHealthy();

  await call('DELETE', `/api/cvs/${ids.cvId}`);
  await call('DELETE', `/api/jds/${ids.jdId}`);
  if (mode === 'before') compose('up -d --force-recreate analysis-service');

  const table = [
    `# Fault experiment results (${mode})`, '',
    `Run at ${new Date().toISOString()}. Client gives up after ${CLIENT_CAP_MS / 1000}s.`, '',
    '| Scenario | Step | HTTP | Time (ms) | error | analysis status | Note |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.scenario} | ${r.step} | ${r.status} | ${r.ms} | ${r.error} | ${r.state} | ${r.note} |`)
  ].join('\n');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', `fault-results-${mode}.md`), `${table}\n`);
  console.log(`\nSaved docs/fault-results-${mode}.md`);
}

main().catch(error => {
  console.error(error.message);
  try { compose('unpause cv-service'); } catch {}
  try { compose('start jd-service analysis-service'); } catch {}
  process.exit(1);
});
