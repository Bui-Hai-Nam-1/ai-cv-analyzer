const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { analyzeCv, analyzeHeuristically, extractText, normalizeCv } = require('../src/cv-processing');

const fixture = path.join(__dirname, '..', '..', '..', 'postman', 'fixtures', 'sample-cv.docx');

test('DOCX text extraction returns the CV text', async () => {
  const text = await extractText(fs.readFileSync(fixture), 'sample-cv.docx');
  assert.match(text, /Nguyen Van A/);
  assert.match(text, /Node\.js/);
});

test('corrupted or unsupported files raise CV_PARSE_FAILED', async () => {
  await assert.rejects(extractText(Buffer.from('not a zip'), 'cv.docx'), { code: 'CV_PARSE_FAILED' });
  await assert.rejects(extractText(Buffer.from('%PDF-broken'), 'cv.pdf'), { code: 'CV_PARSE_FAILED' });
  await assert.rejects(extractText(Buffer.from('hello'), 'cv.txt'), { code: 'CV_PARSE_FAILED' });
});

test('without OPENAI_API_KEY the CV is analyzed heuristically', async () => {
  const saved = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const { provider, data } = await analyzeCv('Tran Thi B\nPhone: 0912345678\nSkills: Java, Spring Boot');
    assert.equal(provider, 'heuristic');
    assert.equal(data.personalInformation.phone, '0912345678');
    assert.deepEqual(data.technicalSkills[0].skills, ['Java', 'Spring Boot']);
  } finally {
    if (saved !== undefined) process.env.OPENAI_API_KEY = saved;
  }
});

test('placeholder values such as N/A and Unknown are stored as null', () => {
  const result = normalizeCv({ personalInformation: { fullName: 'N/A', email: 'Unknown', phone: ' 0900 ' } });
  assert.equal(result.personalInformation.fullName, null);
  assert.equal(result.personalInformation.email, null);
  assert.equal(result.personalInformation.phone, '0900');
});

test('duplicate technical skills across sections are listed once', () => {
  const result = normalizeCv({
    technicalSkills: [{ category: 'Backend', skills: ['Node.js', 'node.js'] }],
    projects: [{ name: 'API', technologies: ['Node.js', 'Redis'] }]
  });
  assert.deepEqual(result.technicalSkills, [
    { category: 'Backend', skills: ['Node.js'] },
    { category: 'Dự án', skills: ['Redis'] }
  ]);
});

test('a CV with no recognizable sections still returns every public section', () => {
  const result = analyzeHeuristically('Just a single line of text without sections');
  for (const key of ['education', 'technicalSkills', 'softSkills', 'projects', 'experience', 'certifications', 'awards', 'languages']) {
    assert.ok(Array.isArray(result[key]), key);
  }
});
