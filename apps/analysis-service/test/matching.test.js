const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAnalysis,
  buildMoreRecommendations,
  buildRuleBasedRecommendations,
  normalizeRequirements,
  normalizeText,
  requirementCoverage,
  requirementMatches
} = require('../src/matching');

test('match score weights required skills and uses structured CV data', () => {
  const result = buildAnalysis({
    content: 'Built APIs using Node.js.',
    parsed_data: { technicalSkills: [{ skills: ['PostgreSQL'] }] }
  }, {
    content: 'Node.js PostgreSQL Docker',
    extracted_requirements: [
      { name: 'Node.js', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'PostgreSQL', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'Docker', category: 'technical_skills', priority: 'nice_to_have', type: 'skill' }
    ]
  });

  assert.equal(result.matchScore, 80);
  assert.equal(result.mustHaveScore, 100);
  assert.deepEqual(result.matchedSkills, ['Node.js', 'PostgreSQL']);
  assert.deepEqual(result.missingSkills, ['Docker']);
  assert.match(result.matchedRequirements[0].evidence, /Node\.js/i);
});

test('matching does not count a skill that appears only as part of another word', () => {
  const result = buildAnalysis({ content: 'I used JavaScript to build a web client.' }, {
    content: 'Java is required.',
    extracted_requirements: [
      { name: 'Java', category: 'technical_skills', priority: 'must_have', type: 'skill' }
    ]
  });

  assert.deepEqual(result.missingSkills, ['Java']);
});

test('matching recognizes a canonical skill inside an AI-expanded skill name', () => {
  const result = buildAnalysis({ content: 'I build APIs with Node.js and PostgreSQL.' }, {
    content: 'Node.js expertise and PostgreSQL database knowledge are required.',
    extracted_requirements: [
      { name: 'Node.js expertise', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'PostgreSQL database knowledge', category: 'technical_skills', priority: 'must_have', type: 'skill' }
    ]
  });

  assert.equal(result.matchScore, 100);
  assert.deepEqual(result.matchedSkills, ['Node.js expertise', 'PostgreSQL database knowledge']);
});

test('multi-skill requirements need evidence for every meaningful skill token', () => {
  assert.equal(requirementMatches('Built a service with Node.js.', {
    name: 'Node.js and React',
    category: 'technical_skills',
    priority: 'must_have',
    type: 'skill'
  }), false);
});

test('matching recognizes common plural forms without matching partial technology names', () => {
  assert.equal(requirementMatches('Designed and implemented REST APIs.', {
    name: 'REST API',
    category: 'technical_skills',
    priority: 'must_have',
    type: 'skill'
  }), true);
});

test('matching tolerates generic skill wording around a specific required technology', () => {
  assert.equal(requirementMatches('Python', {
    name: 'Programming skills in Python',
    category: 'technical_skills',
    priority: 'must_have',
    type: 'skill'
  }), true);
});

test('backend CV evidence earns partial credit for multi-skill JD requirements', () => {
  const result = buildAnalysis({
    content: 'Back End Developer. API Java Spring Boot. PostgreSQL. Docker. Git.',
    parsed_data: {
      technicalSkills: [{ skills: ['Java', 'Spring Boot', 'PostgreSQL', 'Docker', 'Git'] }],
      experience: [{ startDate: '12/2024', endDate: '03/2025' }]
    }
  }, {
    title: 'Backend Developer',
    extracted_requirements: [
      { name: '3-4 năm làm việc với Java và Spring Boot', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'Hiểu biết sâu về RESTful API và WebSocket', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'PostgreSQL và MongoDB', category: 'technical_skills', priority: 'must_have', type: 'skill' },
      { name: 'Làm việc với Docker và Kubernetes', category: 'technical_skills', priority: 'nice_to_have', type: 'skill' },
      { name: 'Sử dụng Git', category: 'technical_skills', priority: 'must_have', type: 'skill' }
    ]
  });

  assert.ok(result.matchScore > 0 && result.matchScore < 100);
  assert.equal(result.matchScore, 88);
  assert.equal(result.mustHaveScore, 83);
  assert.deepEqual(result.matchedSkills, [
    '3-4 năm làm việc với Java và Spring Boot',
    'PostgreSQL và MongoDB',
    'Làm việc với Docker và Kubernetes',
    'Sử dụng Git'
  ]);
  assert.equal(result.improvementRequirements.length, 4);
  assert.equal(result.partiallyMatchedRequirements.length, 4);
  assert.equal(result.partiallyMatchedRequirements[0].coverage, 56);
  assert.ok(result.partiallyMatchedRequirements.every(item => item.evidence));
});

test('a requirement at the 50 percent threshold is fulfilled but remains recommended for improvement', () => {
  const result = buildAnalysis({
    content: 'Back End Developer. Docker.',
    parsed_data: { experience: [{ position: 'Back End Developer' }] }
  }, {
    title: 'Backend Developer',
    content: 'Backend Developer',
    extracted_requirements: [
      { name: 'Docker and Kubernetes', category: 'technical_skills', priority: 'must_have', type: 'skill' }
    ]
  });

  assert.equal(result.matchedRequirements[0].coverage, 50);
  assert.equal(result.missingRequirements.length, 0);
  assert.equal(result.improvementRequirements.length, 1);
  assert.equal(result.recommendations.length, 1);
  assert.deepEqual(result.roleAlignment, {
    candidateRole: 'backend',
    targetRole: 'backend',
    score: 100,
    label: 'BE ↔ BE'
  });
  assert.equal(result.matchScore, 100);
});

test('frontend role alignment contributes to the score for an FE CV and FE job', () => {
  const result = buildAnalysis({
    content: 'Frontend Developer.',
    parsed_data: { experience: [{ position: 'Front End Developer' }] }
  }, {
    title: 'FE',
    content: 'We are hiring a Front-end Developer.',
    extracted_requirements: [
      { name: 'React', category: 'technical_skills', priority: 'must_have', type: 'skill' }
    ]
  });

  assert.deepEqual(result.roleAlignment, {
    candidateRole: 'frontend',
    targetRole: 'frontend',
    score: 100,
    label: 'FE ↔ FE'
  });
  assert.equal(result.requirementScore, 0);
  assert.equal(result.matchScore, 20);
});

test('matching canonicalizes REST, MySQL, and backend spelling variants', () => {
  assert.equal(requirementMatches('REST API, MySQL', {
    name: 'RESTful APIs, My SQL'
  }), true);
  assert.equal(normalizeText('Back End'), 'backend');
  assert.equal(requirementCoverage('PostgreSQL', {
    name: 'PostgreSQL and NoSQL (MongoDB)'
  }).coverage, 0.5);
});

test('alternative technologies use OR semantics without masking other requirements', () => {
  const requirement = { name: 'AWS/GCP/Azure and Kafka or RabbitMQ' };

  assert.equal(requirementCoverage('AWS and Kafka', requirement).coverage, 1);
  assert.equal(requirementCoverage('Kafka', requirement).coverage, 0.5);
  assert.equal(requirementCoverage('WebSocket', { name: 'WebSocket hoặc SignalR' }).coverage, 1);
});

test('preferred skills are split from required skills and still receive improvement suggestions', () => {
  const jd = {
    title: 'FE',
    content: 'Front-end Developer',
    extracted_requirements: [{
      name: 'Có kinh nghiệm chuyên sâu với ReactJS; ưu tiên ứng viên từng làm việc với Next.js (SSR/SSG) và Tailwind CSS.',
      category: 'technical_skills',
      priority: 'must_have',
      type: 'skill'
    }]
  };
  const requirements = normalizeRequirements(jd.extracted_requirements);
  const result = buildAnalysis({
    content: 'Frontend Developer. React.',
    parsed_data: { experience: [{ position: 'Frontend Developer' }] }
  }, jd);

  assert.equal(requirements.length, 2);
  assert.equal(requirements[0].priority, 'must_have');
  assert.equal(requirements[1].priority, 'nice_to_have');
  assert.deepEqual(result.matchedSkills, ['Có kinh nghiệm chuyên sâu với ReactJS']);
  assert.equal(result.improvementRequirements.length, 1);
  assert.equal(result.recommendations.length, 1);
});

test('recommendation links prioritize local searches before international courses', () => {
  const recommendations = buildRuleBasedRecommendations([
    { name: 'Docker', category: 'technical_skills', priority: 'must_have', type: 'skill' },
    { name: 'English', category: 'language', priority: 'nice_to_have', type: 'skill' }
  ]);

  assert.equal(recommendations.length, 2);
  assert.equal(recommendations[0].requirement, 'Docker');
  assert.equal(recommendations[0].resources.length, 3);
  assert.equal(recommendations[0].resources[0].region, 'local');
  assert.match(new URL(recommendations[0].resources[0].url).searchParams.get('q'), /Việt Nam/);
  assert.equal(recommendations[0].resources[1].region, 'local');
  assert.match(recommendations[0].resources[1].url, /youtube\.com\/results/);
  assert.equal(recommendations[0].resources[2].region, 'international');
  assert.doesNotMatch(recommendations[0].resources.map(resource => resource.label).join(' '), /tiếng Việt/i);
  assert.match(recommendations[0].resources[0].url, /google\.com\/search/);
});

test('more recommendations avoid topics already suggested', () => {
  const gaps = [{ name: 'Docker', category: 'technical_skills', priority: 'must_have', type: 'skill' }];
  const initial = buildRuleBasedRecommendations(gaps);
  const more = buildMoreRecommendations(gaps, initial);

  assert.equal(more.length, 1);
  assert.notEqual(more[0].title, initial[0].title);
});
