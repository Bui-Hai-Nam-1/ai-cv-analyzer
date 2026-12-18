// End-to-end API tests through the API Gateway.
// Requires the stack to be running (docker compose up -d) or the 4 services started locally.
//   BASE_URL=http://localhost:8080 node --test tests/e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = process.env.BASE_URL || 'http://localhost:8080';
const ROOT = path.join(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'postman', 'fixtures');
const ANALYSIS_DB = process.env.ANALYSIS_DATABASE_URL || 'postgres://analysis_user:analysis_pass@localhost:5432/analysis_db';
const ctx = {};

async function call(method, url, body, headers = {}) {
  const options = { method, headers };
  if (body instanceof FormData) options.body = body;
  else if (typeof body === 'string') { options.body = body; options.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) { options.body = JSON.stringify(body); options.headers['Content-Type'] = 'application/json'; }
  const response = await fetch(`${BASE}${url}`, options);
  const type = response.headers.get('content-type') || '';
  const data = type.includes('json') ? await response.json() : await response.arrayBuffer();
  return { status: response.status, data, headers: response.headers };
}

function fileForm(buffer, name, type, fields = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append('file', new Blob([buffer], { type }), name);
  return form;
}

async function startProcess(script, env, port) {
  const child = spawn(process.execPath, [path.join(ROOT, script)], { env: { ...process.env, ...env, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://localhost:${port}/health`); return child; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  child.kill();
  throw new Error(`${script} did not start`);
}

test('TC-SYS-01 gateway health returns ok', async () => {
  const res = await call('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'ok');
});

test('TC-SYS-02 gateway serves the CareerLens web UI', async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /CareerLens/);
});

test('TC-SYS-04 /health/services reports every service and database as up', async () => {
  const res = await call('GET', '/health/services');
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'ok');
  for (const name of ['cv-service', 'jd-service', 'analysis-service']) {
    assert.equal(res.data.services[name].status, 'up', name);
    assert.equal(res.data.services[name].database, 'ok', name);
  }
});

test('TC-CV-01 create CV from JSON text', async () => {
  const res = await call('POST', '/api/cvs', { name: 'E2E JSON CV', email: 'e2e@example.com', content: 'Backend developer with Node.js, PostgreSQL, Docker and REST API experience.' });
  assert.equal(res.status, 201);
  assert.equal(res.data.analysis_provider, 'heuristic');
  assert.equal(res.data.file_path, undefined, 'internal file_path must not leak');
  ctx.jsonCvId = res.data.id;
});

test('TC-CV-02 reject CV content shorter than 20 characters', async () => {
  const res = await call('POST', '/api/cvs', { name: 'A', content: 'too short' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'INVALID_CV');
});

test('TC-CV-03 reject malformed JSON body', async () => {
  const res = await call('POST', '/api/cvs', '{"name": "broken"');
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'INVALID_JSON');
});

test('TC-CV-04 upload DOCX CV and extract structured data', async () => {
  const form = fileForm(fs.readFileSync(path.join(FIXTURES, 'sample-cv.docx')), 'sample-cv.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', { name: 'E2E DOCX CV' });
  const res = await call('POST', '/api/cvs', form);
  assert.equal(res.status, 201);
  assert.equal(res.data.file_name, 'sample-cv.docx');
  assert.match(res.data.content, /Node\.js/);
  assert.ok(Array.isArray(res.data.parsed_data.technicalSkills));
  ctx.docxCvId = res.data.id;
});

test('TC-CV-05 reject unsupported file type (.txt) with 415', async () => {
  const res = await call('POST', '/api/cvs', fileForm(Buffer.from('plain text CV content here'), 'cv.txt', 'text/plain'));
  assert.equal(res.status, 415);
  assert.equal(res.data.error, 'UNSUPPORTED_FILE_TYPE');
});

test('TC-CV-06 reject a renamed file whose content is not a real PDF', async () => {
  const res = await call('POST', '/api/cvs', fileForm(Buffer.from('this is not a pdf at all'), 'fake.pdf', 'application/pdf'));
  assert.equal(res.status, 422);
  assert.equal(res.data.error, 'INVALID_FILE');
});

test('TC-CV-07 reject files larger than 10 MB with 413', async () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 10, 0x41);
  big.write('%PDF-1.4');
  const res = await call('POST', '/api/cvs', fileForm(big, 'big.pdf', 'application/pdf'));
  assert.equal(res.status, 413);
  assert.equal(res.data.error, 'FILE_TOO_LARGE');
});

test('TC-CV-08 list CVs contains both new CVs', async () => {
  const res = await call('GET', '/api/cvs');
  assert.equal(res.status, 200);
  const ids = res.data.map(cv => cv.id);
  assert.ok(ids.includes(ctx.jsonCvId) && ids.includes(ctx.docxCvId));
});

test('TC-CV-09 invalid and unknown CV ids return 400 and 404', async () => {
  assert.equal((await call('GET', '/api/cvs/abc')).status, 400);
  assert.equal((await call('GET', '/api/cvs/0')).status, 400);
  const missing = await call('GET', '/api/cvs/999999');
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error, 'CV_NOT_FOUND');
});

test('TC-CV-10 download the original DOCX file', async () => {
  const res = await call('GET', `/api/cvs/${ctx.docxCvId}/file`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="sample-cv\.docx"/);
  assert.equal(Buffer.from(res.data).subarray(0, 2).toString(), 'PK');
});

test('TC-CV-11 inline preview is refused for DOCX', async () => {
  const res = await call('GET', `/api/cvs/${ctx.docxCvId}/file?inline=true`);
  assert.equal(res.status, 415);
  assert.equal(res.data.error, 'CV_PREVIEW_UNSUPPORTED');
});

test('TC-CV-12 a text-only CV has no original file', async () => {
  const res = await call('GET', `/api/cvs/${ctx.jsonCvId}/file`);
  assert.equal(res.status, 404);
  assert.equal(res.data.error, 'CV_FILE_NOT_FOUND');
});

test('TC-CV-13 reanalyze a saved CV', async () => {
  const res = await call('POST', `/api/cvs/${ctx.docxCvId}/reanalyze`);
  assert.equal(res.status, 200);
  assert.equal(res.data.id, ctx.docxCvId);
  assert.ok(res.data.parsed_data);
});

test('TC-JD-01 create JD from text with prioritized requirements', async () => {
  const res = await call('POST', '/api/jds', { title: 'E2E Backend', company: 'Example', content: 'Requirements: Node.js, PostgreSQL, Docker\nNice to have: Kubernetes' });
  assert.equal(res.status, 201);
  const byName = Object.fromEntries(res.data.extracted_requirements.map(item => [item.name, item.priority]));
  assert.equal(byName['Node.js'], 'must_have');
  assert.equal(byName.Kubernetes, 'nice_to_have');
  ctx.textJdId = res.data.id;
});

test('TC-JD-02 reject JD without a title', async () => {
  const res = await call('POST', '/api/jds', { content: 'Requirements: Node.js, PostgreSQL, Docker' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'INVALID_JD');
});

test('TC-JD-03 upload JD as TXT (sample fixture)', async () => {
  const form = fileForm(fs.readFileSync(path.join(FIXTURES, 'sample-jd.txt')), 'sample-jd.txt', 'text/plain', { title: 'E2E Backend Developer' });
  const res = await call('POST', '/api/jds', form);
  assert.equal(res.status, 201);
  assert.equal(res.data.file_name, 'sample-jd.txt');
  const names = res.data.extracted_requirements.map(item => item.name);
  assert.ok(!names.includes('Backend Developer'), 'BUG-002 regression: title must not be a requirement');
  ctx.fileJdId = res.data.id;
});

test('TC-JD-04 reject unsupported JD file type', async () => {
  const res = await call('POST', '/api/jds', fileForm(Buffer.from('MZ'), 'jd.exe', 'application/octet-stream', { title: 'X' }));
  assert.equal(res.status, 415);
});

test('TC-JD-05 reanalyze JD and get it by id', async () => {
  const re = await call('POST', `/api/jds/${ctx.fileJdId}/reanalyze`);
  assert.equal(re.status, 200);
  const res = await call('GET', `/api/jds/${ctx.fileJdId}`);
  assert.equal(res.status, 200);
  assert.ok(res.data.extracted_requirements.length >= 6);
  assert.equal((await call('GET', '/api/jds/999999')).status, 404);
});

test('TC-AN-01 analyze CV vs JD and store a COMPLETED result', async () => {
  const res = await call('POST', '/api/analyses', { cvId: ctx.docxCvId, jdId: ctx.fileJdId });
  assert.equal(res.status, 201);
  assert.equal(res.data.status, 'COMPLETED');
  const r = res.data.result;
  assert.ok(r.matchScore >= 0 && r.matchScore <= 100);
  assert.equal(r.roleAlignment.label, 'BE ↔ BE');
  assert.equal(r.matchedRequirements.length + r.missingRequirements.length, r.totalRequirements);
  const experience = r.matchedRequirements.find(item => item.name.startsWith('Two years'));
  assert.ok(experience, 'BUG-005 regression: 24 months of experience should meet "Two years"');
  ctx.analysisId = res.data.id;
});

test('TC-AN-02 reject invalid analysis input', async () => {
  const res = await call('POST', '/api/analyses', { cvId: -1, jdId: 'abc' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'INVALID_ANALYSIS_INPUT');
});

test('TC-AN-03 unknown CV gives 404 and a FAILED record', async () => {
  const res = await call('POST', '/api/analyses', { cvId: 999999, jdId: ctx.fileJdId });
  assert.equal(res.status, 404);
  assert.equal(res.data.error, 'RELATED_RESOURCE_NOT_FOUND');
  assert.equal(res.data.status, 'FAILED');
  ctx.failedAnalysisId = res.data.analysisId;
});

test('TC-AN-04 skill gaps / recommendations of a FAILED analysis return 409', async () => {
  const gaps = await call('GET', `/api/analyses/${ctx.failedAnalysisId}/skill-gaps`);
  assert.equal(gaps.status, 409);
  assert.equal(gaps.data.error, 'ANALYSIS_NOT_COMPLETED');
  assert.equal((await call('GET', `/api/analyses/${ctx.failedAnalysisId}/recommendations`)).status, 409);
});

test('TC-AN-05 get analysis by id, list, and 404 for unknown id', async () => {
  assert.equal((await call('GET', `/api/analyses/${ctx.analysisId}`)).status, 200);
  const list = await call('GET', '/api/analyses');
  assert.ok(list.data.some(item => item.id === ctx.analysisId));
  assert.equal((await call('GET', '/api/analyses/999999')).status, 404);
  assert.equal((await call('GET', '/api/analyses/x1')).status, 400);
});

test('TC-AN-06 skill gaps endpoint returns missing and improvement lists', async () => {
  const res = await call('GET', `/api/analyses/${ctx.analysisId}/skill-gaps`);
  assert.equal(res.status, 200);
  assert.ok(res.data.missingSkills.includes('Kubernetes'));
  assert.ok(res.data.improvementRequirements.length >= res.data.missingRequirements.length);
});

test('TC-AN-07 recommendations carry safe https learning links', async () => {
  const res = await call('GET', `/api/analyses/${ctx.analysisId}/recommendations`);
  assert.equal(res.status, 200);
  assert.equal(res.data.recommendationProvider, 'rule-based');
  for (const item of res.data.recommendations) {
    assert.equal(item.resources.length, 3);
    for (const resource of item.resources) assert.equal(new URL(resource.url).protocol, 'https:');
  }
});

test('TC-AN-08 "more recommendations" appends until no unique suggestion remains (409)', async () => {
  const first = await call('POST', `/api/analyses/${ctx.analysisId}/recommendations/more`);
  assert.equal(first.status, 200);
  assert.ok(first.data.added.length > 0);
  let last = first;
  for (let i = 0; i < 10 && last.status === 200; i++) last = await call('POST', `/api/analyses/${ctx.analysisId}/recommendations/more`);
  assert.equal(last.status, 409);
  assert.equal(last.data.error, 'NO_MORE_UNIQUE_RECOMMENDATIONS');
  const titles = (await call('GET', `/api/analyses/${ctx.analysisId}/recommendations`)).data.recommendations.map(r => r.title);
  assert.equal(new Set(titles).size, titles.length, 'titles must stay unique');
});

test('TC-AN-09 deprecated /api/analysis alias still works', async () => {
  const res = await call('POST', '/api/analysis', { cvId: ctx.jsonCvId, jdId: ctx.textJdId });
  assert.equal(res.status, 201);
  assert.equal(res.data.status, 'COMPLETED');
});

test('TC-RES-01 [BUG-006] CV Service down → 503 and the analysis is FAILED, not stuck PENDING', async () => {
  const child = await startProcess('apps/analysis-service/src/server.js', {
    DATABASE_URL: ANALYSIS_DB, CV_SERVICE_URL: 'http://localhost:3999', JD_SERVICE_URL: 'http://localhost:3002',
    HTTP_RETRIES: '1', HTTP_TIMEOUT_MS: '500', OPENAI_API_KEY: ''
  }, 3013);
  try {
    const res = await fetch('http://localhost:3013/analyses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cvId: ctx.docxCvId, jdId: ctx.fileJdId }) });
    const data = await res.json();
    assert.equal(res.status, 503);
    assert.equal(data.error, 'UPSTREAM_UNAVAILABLE');
    assert.equal(data.status, 'FAILED');
    const saved = await (await fetch(`http://localhost:3013/analyses/${data.analysisId}`)).json();
    assert.equal(saved.status, 'FAILED');
  } finally { child.kill(); }
});

test('TC-RES-02 slow CV Service → 504 UPSTREAM_TIMEOUT after retry', async () => {
  const slow = http.createServer(() => {}).listen(3998);
  const child = await startProcess('apps/analysis-service/src/server.js', {
    DATABASE_URL: ANALYSIS_DB, CV_SERVICE_URL: 'http://localhost:3998', JD_SERVICE_URL: 'http://localhost:3002',
    HTTP_RETRIES: '1', HTTP_TIMEOUT_MS: '300', OPENAI_API_KEY: ''
  }, 3014);
  try {
    const started = Date.now();
    const res = await fetch('http://localhost:3014/analyses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cvId: ctx.docxCvId, jdId: ctx.fileJdId }) });
    assert.equal(res.status, 504);
    assert.equal((await res.json()).error, 'UPSTREAM_TIMEOUT');
    assert.ok(Date.now() - started >= 600, 'should wait for 2 attempts of 300 ms');
  } finally { child.kill(); slow.closeAllConnections(); slow.close(); }
});

test('TC-RES-03 gateway returns 503 when an upstream service is unreachable', async () => {
  const child = await startProcess('apps/api-gateway/src/server.js', { CV_SERVICE_URL: 'http://localhost:3997' }, 8091);
  try {
    const res = await fetch('http://localhost:8091/api/cvs');
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'UPSTREAM_UNAVAILABLE');
    const health = await fetch('http://localhost:8091/health/services');
    const body = await health.json();
    assert.equal(health.status, 503);
    assert.equal(body.status, 'degraded');
    assert.equal(body.services['cv-service'].status, 'down');
  } finally { child.kill(); }
});

test('TC-DEL-01 delete JD then a second delete returns 404', async () => {
  assert.equal((await call('DELETE', `/api/jds/${ctx.textJdId}`)).status, 204);
  assert.equal((await call('DELETE', `/api/jds/${ctx.textJdId}`)).status, 404);
  assert.equal((await call('DELETE', `/api/jds/${ctx.fileJdId}`)).status, 204);
});

test('TC-DEL-02 delete CV also removes its stored file', async () => {
  assert.equal((await call('DELETE', `/api/cvs/${ctx.docxCvId}`)).status, 204);
  assert.equal((await call('GET', `/api/cvs/${ctx.docxCvId}/file`)).status, 404);
  assert.equal((await call('DELETE', `/api/cvs/${ctx.jsonCvId}`)).status, 204);
  assert.equal((await call('DELETE', `/api/cvs/${ctx.jsonCvId}`)).status, 404);
});
