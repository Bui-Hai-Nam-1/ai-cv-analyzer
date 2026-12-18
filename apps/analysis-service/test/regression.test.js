const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAnalysis,
  buildMoreRecommendations,
  buildRuleBasedRecommendations,
  extractRequirements,
  learningResources,
  normalizeText,
  requirementCoverage
} = require('../src/matching');

test('[BUG-005] spelled-out years are compared with date ranges in the CV text', () => {
  const result = buildAnalysis({
    content: 'Back End Developer\nBackend Developer at Example Co 01/2023 - 12/2024',
    parsed_data: { experience: [{ description: 'Backend Developer at Example Co' }] }
  }, {
    title: 'Backend Developer',
    extracted_requirements: [
      { name: 'Two years building backend applications', category: 'experience', priority: 'must_have', type: 'requirement' }
    ]
  });
  assert.equal(result.matchedRequirements.length, 1);
  assert.ok(result.matchedRequirements[0].coverage >= 50);
  assert.ok(!result.matchedRequirements[0].missingTerms.includes('two'));
});

test('[BUG-005] number words are not reported as missing skill terms', () => {
  const coverage = requirementCoverage('Docker', { name: 'Three years with Docker' }, 36);
  assert.equal(coverage.coverage, 1);
  assert.deepEqual(coverage.missingTerms, []);
});

test('[BUG-007] normalizeText removes Vietnamese diacritics and canonicalizes aliases', () => {
  assert.equal(normalizeText('Kỹ năng Đàm phán'), 'ky nang dam phan');
  assert.equal(normalizeText('ReactJS, NodeJS, K8s'), 'react node.js kubernetes');
  assert.equal(normalizeText('CI/CD'), 'cicd');
});

test('C++ and C# tokens are kept intact during normalization', () => {
  assert.equal(normalizeText('C++ / C#'), 'c++ or c#');
});

test('a JD without structured requirements falls back to line extraction', () => {
  const requirements = extractRequirements('Requirements:\n- Python, Docker\nNice to have:\n- Kubernetes');
  assert.deepEqual(requirements.map(item => [item.name, item.priority]), [
    ['Python', 'must_have'], ['Docker', 'must_have'], ['Kubernetes', 'nice_to_have']
  ]);
  const result = buildAnalysis({ content: 'Python developer' }, { content: 'Requirements: Python, Go' });
  assert.equal(result.totalRequirements, 2);
  assert.match(result.note, /chưa có yêu cầu cấu trúc/);
});

test('role mismatch (FE CV vs BE job) lowers the score through the 20 percent role weight', () => {
  const result = buildAnalysis({
    content: 'Frontend Developer. Docker.',
    parsed_data: { experience: [{ position: 'Frontend Developer' }] }
  }, {
    title: 'Backend Developer',
    content: 'Backend Developer',
    extracted_requirements: [{ name: 'Docker', category: 'technical_skills', priority: 'must_have', type: 'skill' }]
  });
  assert.equal(result.roleAlignment.label, 'FE ↔ BE');
  assert.equal(result.roleAlignment.score, 0);
  assert.equal(result.requirementScore, 100);
  assert.equal(result.matchScore, 80);
});

test('an empty JD yields a zero score without throwing', () => {
  const result = buildAnalysis({ content: 'Anything' }, { content: '', extracted_requirements: [] });
  assert.equal(result.matchScore, 0);
  assert.equal(result.totalRequirements, 0);
  assert.equal(result.mustHaveScore, null);
});

test('learning resource links are https and URL-encoded', () => {
  const links = learningResources({ name: 'C# & .NET' });
  for (const link of links) assert.equal(new URL(link.url).protocol, 'https:');
  assert.equal(new URL(links[0].url).searchParams.get('q'), 'C# & .NET khóa học Việt Nam');
});

test('[BUG-008] "more recommendations" stops after every variant has been used', () => {
  const gaps = [{ name: 'Docker', category: 'technical_skills', priority: 'must_have', type: 'skill' }];
  let all = buildRuleBasedRecommendations(gaps);
  for (let round = 0; round < 6; round++) all = [...all, ...buildMoreRecommendations(gaps, all)];
  assert.equal(all.length, 5);
  assert.equal(new Set(all.map(item => item.title)).size, 5);
  assert.deepEqual(buildMoreRecommendations(gaps, all), []);
});
