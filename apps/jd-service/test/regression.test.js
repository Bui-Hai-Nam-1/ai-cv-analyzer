const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classifyCategory, extractHeuristically, extractText, normalizeRequirements } = require('../src/jd-processing');

const sampleJd = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'postman', 'fixtures', 'sample-jd.txt'), 'utf8');

test('[BUG-002] the job title above the first section is not extracted as a requirement', () => {
  const names = extractHeuristically(sampleJd).map(item => item.name);
  assert.ok(!names.includes('Backend Developer'));
  assert.ok(names.includes('Node.js backend development'));
});

test('[BUG-003] an Experience section after Nice-to-have is must_have again', () => {
  const experience = extractHeuristically(sampleJd).find(item => item.name.startsWith('Two years'));
  assert.equal(experience.priority, 'must_have');
  assert.equal(experience.category, 'experience');
  const kubernetes = extractHeuristically(sampleJd).find(item => item.name === 'Kubernetes');
  assert.equal(kubernetes.priority, 'nice_to_have');
});

test('[BUG-004] bullets under Responsibilities and Benefits are skipped', () => {
  const names = extractHeuristically([
    'Responsibilities:',
    '- Design REST services',
    '- Review pull requests',
    'Requirements:',
    '- Go, Redis',
    'Benefits:',
    '- 13th month salary'
  ].join('\n')).map(item => item.name);
  assert.deepEqual(names, ['Go', 'Redis']);
});

test('a JD with no headings still extracts every line', () => {
  const names = extractHeuristically('Python, SQL\nGood communication').map(item => item.name);
  assert.deepEqual(names, ['Python', 'SQL', 'Good communication']);
});

test('duplicate requirements keep the must_have version', () => {
  const result = normalizeRequirements([
    { name: 'Docker', priority: 'nice_to_have' },
    { name: 'docker', priority: 'must_have' }
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].priority, 'must_have');
});

test('unknown requirements fall back to the "other" category', () => {
  assert.equal(classifyCategory('Willing to travel'), 'other');
});

test('TXT extraction reads UTF-8 Vietnamese text and rejects unsupported extensions', async () => {
  const text = await extractText(Buffer.from('Yêu cầu: Node.js, PostgreSQL', 'utf8'), 'jd.txt');
  assert.equal(text, 'Yêu cầu: Node.js, PostgreSQL');
  await assert.rejects(extractText(Buffer.from('x'), 'jd.exe'), { code: 'UNSUPPORTED_FILE_TYPE' });
  await assert.rejects(extractText(Buffer.from('   '), 'jd.txt'), { code: 'JD_PARSE_FAILED' });
});
