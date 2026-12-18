const categories = ['technical_skills', 'soft_skills', 'experience', 'education', 'language', 'other'];
const MATCHED_COVERAGE_THRESHOLD = 0.5;
const ROLE_ALIGNMENT_WEIGHT = 20;
const genericSkillWords = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'for', 'from', 'in', 'of', 'to', 'at', 'by',
  'required', 'requirement', 'requirements', 'experience', 'expertise', 'expert',
  'proficiency', 'proficient', 'knowledge', 'understanding', 'strong', 'good',
  'excellent', 'working', 'familiar', 'familiarity', 'programming', 'skill', 'skills', 'related',
  'relevant', 'database', 'development', 'developer', 'framework', 'frameworks',
  'technology', 'technologies', 'containerization', 'degree', 'years', 'year', 'minimum',
  'least', 'plus', 'preferred', 'nice', 'have', 'must', 'should', 'is', 'are', 's',
  'anh', 'bao', 'bang', 'biet', 'bo', 'cac', 'can', 'co', 'cua', 'duoc', 'da',
  'doi', 'de', 'den', 'gom', 'giua', 'hien', 'hieu', 'hoa', 'hoac', 'kha', 'khi',
  'kinh', 'la', 'lam', 'lon', 'moi', 'mot', 'nam', 'nang', 'nen', 'nhung', 'noi',
  'qua', 'quan', 'sau', 'se', 'su', 'thanh', 'theo', 'thuc', 'thao', 'thong', 'tot',
  'trong', 'trien', 'tu', 'ung', 'va', 've', 'voi', 'viec', 'yeu', 'cau', 'co', 'so',
  'lieu', 'moi', 'truong', 'toi', 'uu', 'xu', 'ly', 'he', 'thong', 'cong', 'cu',
  'phuong', 'phap', 'muc', 'tuong', 'duong', 'diem', 'cong', 'loi', 'the', 'bo',
  'sung', 'hoat', 'dong', 'tich', 'hop', 'nay', 'dung', 'nghiem', 'ky', 'thoi',
  'gian', 'kien', 'truc', 'ma', 'nguon', 'te', 'y', 'du', 'lieu', 'ban', 'cho',
  'tren', 'khai', 'mat', 'tiep', 'giao', 'an', 'backend', 'equivalent',
  'communication', 'integration', 'through', 'via', 'stack', 'o', 'chuyen', 'tien',
  'vien', 'tung', 'dinh', 'uu', 'nguoi', 'xac', 'ro', 'quy', 'trinh', 'viet',
  'phia', 'tieu', 'chuan', 'truy', 'cap', 'phat', 'phan', 'mem', 'linh', 'quy',
  'te', 'tac'
]);
const skillAliases = new Map([
  ['nodejs', 'node.js'], ['reactjs', 'react'], ['react.js', 'react'],
  ['postgres', 'postgresql'], ['postgresql', 'postgresql'],
  ['k8s', 'kubernetes'], ['js', 'javascript'], ['ts', 'typescript'],
  ['apis', 'api'], ['microservices', 'microservice'], ['restful', 'rest'],
  ['html5', 'html'], ['css3', 'css'],
  ['nosql', 'nosql'], ['mysql', 'mysql'], ['mongodb', 'mongodb'],
  ['websockets', 'websocket'], ['rabbitmq', 'rabbitmq'], ['oauth2', 'oauth2'],
  ['apns', 'apns'], ['fcms', 'fcm'], ['signalr', 'signalr'],
  ['prometheus', 'prometheus'], ['grafana', 'grafana'], ['kafkas', 'kafka']
]);

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd') // BUG-007: lowercase first so an uppercase "Đ" is not dropped
    .replace(/\bback[\s-]+end\b/g, 'backend')
    .replace(/\bfront[\s-]+end\b/g, 'frontend')
    .replace(/\bmy\s+sql\b/g, 'mysql')
    .replace(/\bnode\s+js\b/g, 'node.js')
    .replace(/\brestful\s+apis?\b/g, 'rest api')
    .replace(/\bspringboot\b/g, 'spring boot')
    .replace(/\bmicro\s+services?\b/g, 'microservice')
    .replace(/\bci\s*\/\s*cd\b/g, 'cicd')
    .replace(/\s*\/\s*/g, ' or ')
    .replace(/\bhoac\b/g, 'or')
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map(token => token.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean)
    .map(token => skillAliases.get(token) || token)
    .join(' ');
}

function inferCategory(name) {
  const value = normalizeText(name);
  if (/\b(english|vietnamese|language|ielts|toeic|toefl|japanese|korean|chinese|french|german)\b/.test(value)) return 'language';
  if (/\b(years?|experience|experienced|senior|junior|internship)\b/.test(value)) return 'experience';
  if (/\b(degree|bachelor|master|university|education|graduate|gpa)\b/.test(value)) return 'education';
  if (/\b(communication|teamwork|leadership|problem solving|adaptability|collaboration|negotiation|soft skills)\b/.test(value)) return 'soft_skills';
  if (/\b(python|java|javascript|typescript|node|react|angular|vue|postgresql|mysql|mongodb|sql|docker|kubernetes|aws|azure|git|api|cloud|fastapi|spring|net|c\+\+|golang|ruby|php|linux|redis|kafka|graphql|terraform|machine learning|data analysis)\b/.test(value)) {
    return 'technical_skills';
  }
  return 'other';
}

function normalizeRequirements(items) {
  if (!Array.isArray(items)) return [];
  const optionalRequirement = /(nice[\s-]*to[\s-]*have|preferred|bonus|optional|ưu\s+tiên|điểm\s+cộng|lợi\s+thế)/i;
  return items.flatMap(item => {
    const source = typeof item === 'string' ? { name: item } : item && typeof item === 'object' ? item : {};
    const name = typeof source.name === 'string' ? source.name.trim() : '';
    if (!name) return [];
    const parts = name.split(/;\s*(?=(?:nice[\s-]*to[\s-]*have|preferred|bonus|optional|ưu\s+tiên|điểm\s+cộng|lợi\s+thế))/i);
    return parts.map(part => {
      const partName = part.trim();
      const category = categories.includes(source.category) ? source.category : inferCategory(partName);
      return {
        name: partName,
        category,
        priority: source.priority === 'nice_to_have' || optionalRequirement.test(partName)
          ? 'nice_to_have'
          : 'must_have',
        type: source.type === 'skill' || ['technical_skills', 'soft_skills', 'language'].includes(category)
          ? 'skill'
          : 'requirement',
        description: typeof source.description === 'string' ? source.description : null
      };
    });
  });
}

function extractRequirements(content) {
  const preferred = /\b(nice[\s-]*to[\s-]*have|preferred|bonus|optional|advantageous)\b/i;
  const result = [];
  let sectionPriority = 'must_have';
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '');
    if (!line) continue;
    const section = line.replace(/:$/, '').trim();
    if (/^(?:requirements?|qualifications?|must[\s-]*have)$/i.test(section)) {
      sectionPriority = 'must_have';
      continue;
    }
    if (/^(?:nice[\s-]*to[\s-]*have|preferred)$/i.test(section)) {
      sectionPriority = 'nice_to_have';
      continue;
    }
    if (/^(?:responsibilities|about the role|what you(?:'|’)ll do|benefits?)$/i.test(section)) continue;
    const priority = preferred.test(line) ? 'nice_to_have' : sectionPriority;
    for (const name of line.replace(preferred, '').split(/[;,|]/).map(value => value.trim()).filter(Boolean)) {
      if (/^(?:requirements?|qualifications?|must[\s-]*have)$/i.test(name)) continue;
      const category = inferCategory(name);
      result.push({
        name,
        category,
        priority,
        type: ['technical_skills', 'soft_skills', 'language'].includes(category) ? 'skill' : 'requirement',
        description: null
      });
    }
  }
  return normalizeRequirements(result);
}

function requirementMatches(cvText, requirement) {
  return requirementCoverage(cvText, requirement).coverage === 1;
}

function requirementCoverage(cvText, requirement, candidateExperienceMonths = 0) {
  const normalizedRequirement = normalizeText(requirement.name)
    .replace(/\bnosql\s+(?=mongodb\b)/, '');
  if (!normalizedRequirement) return { coverage: 0, matchedTerms: [], missingTerms: [] };
  const normalizedCv = normalizeText(cvText);
  const clauses = normalizedRequirement.split(/\s+and\s+/);
  const mandatoryTerms = [];
  const alternativeGroups = [];
  const isMeaningful = token => !genericSkillWords.has(token) && !Object.hasOwn(numberWords, token) && !/^\d+(?:\.\d+)?\+?$/.test(token);
  for (const clause of clauses) {
    const alternatives = clause.split(/\s+or\s+/).map(option =>
      [...new Set(option.split(' ').filter(isMeaningful))]
    );
    if (alternatives.length > 1) {
      const options = alternatives.filter(option => option.length);
      if (options.length) alternativeGroups.push(options);
    } else {
      mandatoryTerms.push(...alternatives[0]);
    }
  }
  const keyTerms = [...new Set(mandatoryTerms)];
  if (!keyTerms.length && !alternativeGroups.length) {
    const present = ` ${normalizedCv} `.includes(` ${normalizedRequirement} `);
    return { coverage: present ? 1 : 0, matchedTerms: present ? [normalizedRequirement] : [], missingTerms: [] };
  }
  const cvTerms = new Set(normalizedCv.split(' '));
  const matchedTerms = keyTerms.filter(token => cvTerms.has(token));
  const missingTerms = keyTerms.filter(token => !cvTerms.has(token));
  let satisfiedGroups = 0;
  for (const group of alternativeGroups) {
    const matchedOption = group.find(option => option.every(token => cvTerms.has(token)));
    if (matchedOption) {
      satisfiedGroups++;
      matchedTerms.push(...matchedOption);
    } else {
      missingTerms.push(...group.flat());
    }
  }
  const coverageUnits = keyTerms.length + alternativeGroups.length;
  const coverage = coverageUnits
    ? (keyTerms.filter(token => cvTerms.has(token)).length + satisfiedGroups) / coverageUnits
    : 0;

  const requiredYears = requiredExperienceYears(requirement.name);
  if (requiredYears) {
    const explicitYears = [...normalizedCv.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:years?|nam)\b/g)]
      .map(match => Number(match[1]))
      .filter(Number.isFinite);
    const experienceCoverage = Math.min(1, Math.max(candidateExperienceMonths / (requiredYears * 12), ...explicitYears.map(years => years / requiredYears), 0));
    return {
      coverage: (coverage + experienceCoverage) / 2,
      matchedTerms,
      missingTerms
    };
  }

  return { coverage, matchedTerms, missingTerms };
}

// BUG-005: JDs often spell the number ("Two years ..."); map English number words to digits.
const numberWords = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const numberWordPattern = new RegExp(`\\b(${Object.keys(numberWords).join('|')})\\b`, 'g');

function requiredExperienceYears(value) {
  const text = normalizeText(value).replace(numberWordPattern, word => String(numberWords[word]));
  const range = text.match(/\b(\d+)\s+(\d+)\s+(?:years?|nam)\b/);
  if (range) return Number(range[1]);
  const minimum = text.match(/\b(?:at least|minimum|min)\s+(\d+)\s+(?:years?|nam)\b/);
  if (minimum) return Number(minimum[1]);
  const single = text.match(/\b(\d+)\s*(?:years?|nam)\b/);
  return single ? Number(single[1]) : null;
}

function experienceMonths(cv, contentText = '') {
  const experiences = Array.isArray(cv?.experience) ? cv.experience : [];
  const parseMonth = value => {
    const match = String(value || '').match(/\b(\d{1,2})[/-](\d{4})\b/);
    if (!match) return null;
    const month = Number(match[1]);
    return month >= 1 && month <= 12 ? Number(match[2]) * 12 + month - 1 : null;
  };
  const datedMonths = experiences.reduce((sum, item) => {
    const start = parseMonth(item.startDate);
    const end = parseMonth(item.endDate);
    return start !== null && end !== null && end >= start ? sum + end - start + 1 : sum;
  }, 0);
  if (datedMonths) return datedMonths;
  // BUG-005: heuristic CV parsing leaves startDate/endDate empty, so fall back to
  // "MM/YYYY - MM/YYYY" ranges written in the CV text itself.
  return [...String(contentText || '').matchAll(/\b(\d{1,2}[/-]\d{4})\s*[-–]\s*(\d{1,2}[/-]\d{4})\b/g)]
    .reduce((sum, match) => {
      const start = parseMonth(match[1]);
      const end = parseMonth(match[2]);
      return start !== null && end !== null && end >= start ? sum + end - start + 1 : sum;
    }, 0);
}

function findEvidence(cv, matchedTerms) {
  const lines = String(cv.content || '').split(/[\r\n;|]+|(?<=[!?])\s+|(?<=\.)\s+/).map(line => line.trim()).filter(Boolean);
  const line = lines.find(value => {
    const lineTerms = new Set(normalizeText(value).split(' '));
    return matchedTerms.some(term => lineTerms.has(term));
  });
  if (line) return line.slice(0, 220);
  return 'Được nhận diện trong dữ liệu CV đã phân tích.';
}

function classifyRole(value) {
  const text = normalizeText(value);
  const frontendMentions = [...text.matchAll(/\bfrontend\b|\bclient side\b|\bui ux\b/g)].length;
  const backendMentions = [...text.matchAll(/\bbackend\b|\bserver side\b/g)].length;
  if (frontendMentions === backendMentions) return null;
  return frontendMentions > backendMentions ? 'frontend' : 'backend';
}

function roleAlignment(cv, jd) {
  const experiences = Array.isArray(cv.parsed_data?.experience) ? cv.parsed_data.experience : [];
  const technicalSkills = Array.isArray(cv.parsed_data?.technicalSkills) ? cv.parsed_data.technicalSkills : [];
  const experienceRoles = experiences.map(item => item.position || '').join(' ');
  const cvHeader = String(cv.content || '').split(/\r?\n/).slice(0, 8).join(' ');
  let candidateRole = classifyRole(`${experienceRoles} ${cvHeader}`);
  if (!candidateRole) {
    const skillCategories = technicalSkills.map(item => item.category || '').join(' ');
    candidateRole = classifyRole(skillCategories);
  }
  const targetRole = classifyRole(`${jd.title || ''} ${String(jd.content || '').slice(0, 1800)}`);
  const score = candidateRole && targetRole
    ? candidateRole === targetRole ? 100 : 0
    : null;
  const label = candidateRole && targetRole
    ? `${candidateRole === 'frontend' ? 'FE' : 'BE'} ↔ ${targetRole === 'frontend' ? 'FE' : 'BE'}`
    : null;
  return { candidateRole, targetRole, score, label };
}

function learningResources(requirement) {
  const query = requirement.name;
  return [
    {
      label: 'Khóa học phù hợp',
      type: 'course_search',
      region: 'local',
      url: `https://www.google.com/search?q=${encodeURIComponent(`${query} khóa học Việt Nam`)}`
    },
    {
      label: 'Video hướng dẫn',
      type: 'video_search',
      region: 'local',
      url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${query} hướng dẫn`)}`
    },
    {
      label: 'Khóa học quốc tế',
      type: 'course_search',
      region: 'international',
      url: `https://www.google.com/search?q=${encodeURIComponent(`${query} online course`)}`
    }
  ];
}

function recommendationFor(requirement, title, action, source = 'rule-based') {
  return {
    requirement: requirement.name,
    category: requirement.category,
    priority: requirement.priority,
    title,
    action,
    source,
    resources: learningResources(requirement)
  };
}

function buildRuleBasedRecommendations(missingRequirements) {
  return missingRequirements.slice(0, 20).map(requirement => {
    const name = requirement.name;
    const action = requirement.category === 'experience'
      ? `Thực hiện một dự án nhỏ có tiêu chí nghiệm thu rõ ràng để tạo bằng chứng thực hành cho yêu cầu "${name}".`
      : requirement.category === 'soft_skills'
        ? `Luyện tập "${name}" qua tình huống công việc thực tế, ghi lại ví dụ cụ thể và chuẩn bị cách trình bày trong phỏng vấn.`
        : requirement.category === 'education'
          ? `Đối chiếu yêu cầu "${name}" với bằng cấp hiện có; nếu còn thiếu kiến thức nền, học theo giáo trình liên quan và bổ sung minh chứng phù hợp.`
          : `Học nền tảng "${name}", sau đó áp dụng vào một bài tập hoặc dự án nhỏ và ghi lại kết quả có thể kiểm chứng.`;
    return recommendationFor(requirement, `Lộ trình học ${name}`, action);
  });
}

function buildMoreRecommendations(missingRequirements, existingRecommendations) {
  const existing = Array.isArray(existingRecommendations) ? existingRecommendations : [];
  const titleSet = new Set(existing.map(item => normalizeText(typeof item === 'string' ? item : item?.title)));
  const countByRequirement = new Map();
  for (const item of existing) {
    const name = typeof item === 'string' ? '' : normalizeText(item?.requirement);
    if (name) countByRequirement.set(name, (countByRequirement.get(name) || 0) + 1);
  }

  const additions = [];
  const variants = [
    (name) => [`Dự án thực hành ${name}`, `Xây dựng một sản phẩm nhỏ sử dụng "${name}", chia thành các bước học, triển khai và tự kiểm thử.`],
    (name) => [`Bài tập ứng dụng ${name}`, `Luyện "${name}" bằng các bài tập tăng dần độ khó; lưu lại lời giải và giải thích lựa chọn kỹ thuật.`],
    (name) => [`Ôn phỏng vấn về ${name}`, `Ôn các khái niệm cốt lõi của "${name}", thực hành câu hỏi tình huống và chuẩn bị ví dụ minh chứng.`],
    (name) => [`Portfolio với ${name}`, `Bổ sung "${name}" vào một dự án portfolio có README, hướng dẫn chạy và kết quả kiểm thử.`]
  ];

  for (const requirement of missingRequirements) {
    const key = normalizeText(requirement.name);
    // BUG-008: pick the first variant not used yet instead of indexing by the
    // existing count, which always skipped the first variant.
    const next = variants.map(variant => variant(requirement.name))
      .find(([title]) => !titleSet.has(normalizeText(title)));
    if (!next) continue;
    const [title, action] = next;
    additions.push(recommendationFor(requirement, title, action));
    titleSet.add(normalizeText(title));
    countByRequirement.set(key, (countByRequirement.get(key) || 0) + 1);
    if (additions.length >= 5) break;
  }
  return additions;
}

function buildAnalysis(cv, jd) {
  const requirements = normalizeRequirements(jd.extracted_requirements);
  const activeRequirements = requirements.length ? requirements : extractRequirements(jd.content);
  const cvText = [cv.content, JSON.stringify(cv.parsed_data || {})].join(' ');
  const candidateExperienceMonths = experienceMonths(cv.parsed_data || {}, cv.content);
  const matchedRequirements = [];
  const missingRequirements = [];
  const improvementRequirements = [];
  let matchedWeight = 0;
  let mustHaveCoverage = 0;
  const roleMatch = roleAlignment(cv, jd);
  for (const requirement of activeRequirements) {
    const coverageResult = requirementCoverage(cvText, requirement, candidateExperienceMonths);
    const meetsThreshold = coverageResult.coverage >= MATCHED_COVERAGE_THRESHOLD;
    const scoreCoverage = meetsThreshold ? 1 : coverageResult.coverage;
    matchedWeight += scoreCoverage * (requirement.priority === 'nice_to_have' ? 1 : 2);
    if (requirement.priority !== 'nice_to_have') mustHaveCoverage += scoreCoverage;
    const assessedRequirement = {
      ...requirement,
      coverage: Math.round(coverageResult.coverage * 100),
      matchedTerms: coverageResult.matchedTerms,
      missingTerms: coverageResult.missingTerms
    };
    const assessedWithEvidence = {
      ...assessedRequirement,
      evidence: coverageResult.matchedTerms.length
        ? findEvidence(cv, coverageResult.matchedTerms)
        : null
    };
    if (meetsThreshold) matchedRequirements.push(assessedWithEvidence);
    else missingRequirements.push(assessedWithEvidence);
    if (coverageResult.coverage < 1) improvementRequirements.push(assessedWithEvidence);
  }
  const weight = requirement => requirement.priority === 'nice_to_have' ? 1 : 2;
  const totalWeight = activeRequirements.reduce((sum, item) => sum + weight(item), 0);
  const mustHaveRequirements = activeRequirements.filter(item => item.priority !== 'nice_to_have');
  const matchedMustHaveCount = matchedRequirements.filter(item => item.priority !== 'nice_to_have').length;
  const requirementScore = totalWeight ? Math.round(matchedWeight / totalWeight * 100) : 0;
  const roleWeight = roleMatch.score === null ? 0 : ROLE_ALIGNMENT_WEIGHT;
  const matchScore = Math.round(requirementScore * (1 - roleWeight / 100) + (roleMatch.score || 0) * (roleWeight / 100));
  const breakdown = Object.fromEntries(categories.map(category => {
    const categoryRequirements = activeRequirements.filter(item => item.category === category);
    const categoryMatched = matchedRequirements.filter(item => item.category === category);
    const categoryTotalWeight = categoryRequirements.reduce((sum, item) => sum + weight(item), 0);
    const categoryMatchedWeight = categoryMatched.reduce((sum, item) => sum + weight(item), 0)
      + missingRequirements
        .filter(item => item.category === category)
        .reduce((sum, item) => sum + (item.coverage / 100) * weight(item), 0);
    return [category, {
      total: categoryRequirements.length,
      matched: categoryMatched.length,
      score: categoryTotalWeight ? Math.round(categoryMatchedWeight / categoryTotalWeight * 100) : null
    }];
  }));
  return {
    matchScore,
    requirementScore,
    roleAlignment: roleMatch,
    mustHaveScore: mustHaveRequirements.length
      ? Math.round(mustHaveCoverage / mustHaveRequirements.length * 100)
      : null,
    matchedMustHaveCount,
    totalMustHaveCount: mustHaveRequirements.length,
    totalRequirements: activeRequirements.length,
    matchedSkills: matchedRequirements.filter(item => item.type === 'skill').map(item => item.name),
    missingSkills: missingRequirements.filter(item => item.type === 'skill').map(item => item.name),
    matchedRequirements,
    missingRequirements,
    improvementRequirements,
    partiallyMatchedRequirements: improvementRequirements.filter(item => item.coverage > 0),
    breakdown,
    recommendations: buildRuleBasedRecommendations(improvementRequirements),
    recommendationProvider: 'rule-based',
    note: requirements.length
      ? 'Yêu cầu có mức phù hợp từ 50% được tính là đạt ngưỡng; các phần còn thiếu vẫn có gợi ý cải thiện. Điểm tổng hợp trọng số yêu cầu must-have gấp đôi nice-to-have và, khi nhận diện được vai trò, tính thêm 20% độ khớp FE/BE. Số năm kinh nghiệm được đánh giá riêng.'
      : 'JD chưa có yêu cầu cấu trúc; hệ thống tạm đối chiếu các dòng và cụm yêu cầu đọc được trong nội dung.'
  };
}

module.exports = {
  buildAnalysis,
  buildMoreRecommendations,
  buildRuleBasedRecommendations,
  extractRequirements,
  learningResources,
  normalizeRequirements,
  normalizeText,
  requirementCoverage,
  requirementMatches
};
