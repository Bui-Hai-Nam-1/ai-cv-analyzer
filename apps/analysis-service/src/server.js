const express = require('express');
const { Pool } = require('pg');
const { createHttpClient } = require('./http-client');
const {
  buildAnalysis,
  buildMoreRecommendations,
  buildRuleBasedRecommendations,
  learningResources,
  normalizeText
} = require('./matching');

const app = express();
app.use(express.json({ limit: '1mb' }));
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const port = process.env.PORT || 3003;
const timeoutMs = Number(process.env.HTTP_TIMEOUT_MS || 2500);
const retries = Number(process.env.HTTP_RETRIES || 1);
const cvBase = process.env.CV_SERVICE_URL || 'http://localhost:3001';
const jdBase = process.env.JD_SERVICE_URL || 'http://localhost:3002';

function containsVietnamese(value) {
  return /[\u00c0-\u024f\u1e00-\u1eff]/i.test(String(value || ''));
}

function localizeDuration(value) {
  const match = String(value || '').match(/^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*(day|week|month)s?\s*$/i);
  if (!match) return null;
  const unit = { day: 'ngày', week: 'tuần', month: 'tháng' }[match[3].toLowerCase()];
  return `${match[1]}${match[2] ? `–${match[2]}` : ''} ${unit} (ước tính)`;
}

const http = createHttpClient({
  timeoutMs,
  retries,
  breakerOptions: {
    failureThreshold: Number(process.env.CB_FAILURE_THRESHOLD || 3),
    resetTimeoutMs: Number(process.env.CB_RESET_TIMEOUT_MS || 10000)
  }
});
const MAX_ATTEMPTS = Number(process.env.ANALYSIS_MAX_ATTEMPTS || 5);
const RECONCILE_INTERVAL_MS = Number(process.env.RECONCILE_INTERVAL_MS || 30000);
const inProgress = new Set();

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS analyses (
    id SERIAL PRIMARY KEY, cv_id INTEGER NOT NULL, jd_id INTEGER NOT NULL,
    status TEXT NOT NULL, result JSONB, error TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query('ALTER TABLE analyses ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0');
}

function getWithRetry(url) {
  return http.getJson(url);
}

// Maps an error from the multi-step flow to an HTTP status and error code.
function describeError(error) {
  if (error.code === 'AI_RECOMMENDATION_FAILED') {
    return { status: 502, code: 'AI_RECOMMENDATION_FAILED', message: 'Không thể tạo đề xuất bằng AI. Vui lòng kiểm tra cấu hình AI và thử lại.' };
  }
  if (error.status === 404) {
    return { status: 404, code: 'RELATED_RESOURCE_NOT_FOUND', message: 'CV hoặc JD được chọn không tồn tại.' };
  }
  if (error.status >= 400 && error.status < 500) {
    return { status: 422, code: 'RELATED_RESOURCE_INVALID', message: 'Service phụ thuộc từ chối dữ liệu CV/JD được yêu cầu.' };
  }
  if (error.code === 'CIRCUIT_OPEN') {
    return { status: 503, code: 'UPSTREAM_CIRCUIT_OPEN', message: 'Service phụ thuộc đang lỗi liên tục; tạm ngắt gọi để bảo vệ hệ thống. Phân tích được giữ ở trạng thái PENDING và sẽ tự thử lại.' };
  }
  if (error.status === 504) {
    return { status: 504, code: 'UPSTREAM_TIMEOUT', message: 'Service phụ thuộc phản hồi quá thời gian. Phân tích được giữ ở trạng thái PENDING và sẽ tự thử lại.' };
  }
  if (error.status === 503) {
    return { status: 503, code: 'UPSTREAM_UNAVAILABLE', message: 'Service phụ thuộc không khả dụng. Phân tích được giữ ở trạng thái PENDING và sẽ tự thử lại.' };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Không thể hoàn tất phân tích.' };
}

// A business error (4xx from CV/JD) or an AI failure is a final outcome -> FAILED.
// An infrastructure error (503/504, open circuit) leaves the outcome unknown -> PENDING.
function isFinalFailure(error) {
  return (error.status >= 400 && error.status < 500) || error.code === 'AI_RECOMMENDATION_FAILED';
}

// Multi-step flow: (1) read CV from CV Service, (2) read JD from JD Service,
// (3) score + recommendations, (4) persist COMPLETED. Steps 1-2 are reads, so
// nothing has to be compensated on failure; the record state carries the outcome.
async function runAnalysis(analysisId, cvId, jdId) {
  if (inProgress.has(analysisId)) {
    const error = new Error('ANALYSIS_IN_PROGRESS');
    error.code = 'ANALYSIS_IN_PROGRESS';
    throw error;
  }
  inProgress.add(analysisId);
  try {
    await pool.query('UPDATE analyses SET attempts=attempts+1, updated_at=NOW() WHERE id=$1', [analysisId]);
    try {
      const [cv, jd] = await Promise.all([
        getWithRetry(`${cvBase}/cvs/${cvId}`),
        getWithRetry(`${jdBase}/jds/${jdId}`)
      ]);
      const result = buildAnalysis(cv, jd);
      if (process.env.OPENAI_API_KEY && (result.improvementRequirements || result.missingRequirements).length) {
        result.recommendations = await createAiRecommendations(result, jd);
        result.recommendationProvider = process.env.OPENAI_MODEL || 'gpt-4o-mini';
      }
      const saved = await pool.query(
        `UPDATE analyses SET status='COMPLETED', result=$1, error=NULL, updated_at=NOW()
         WHERE id=$2 RETURNING *`,
        [JSON.stringify(result), analysisId]
      );
      return saved.rows[0];
    } catch (error) {
      const final = isFinalFailure(error);
      const exhausted = !final && await attemptsExhausted(analysisId);
      const status = final || exhausted ? 'FAILED' : 'PENDING';
      try {
        await pool.query(
          'UPDATE analyses SET status=$1, error=$2, updated_at=NOW() WHERE id=$3',
          [status, exhausted ? `${error.message} (đã thử ${MAX_ATTEMPTS} lần)` : error.message, analysisId]
        );
      } catch (updateError) {
        console.error('Failed to persist analysis state:', updateError.message);
      }
      error.analysisStatus = status;
      throw error;
    }
  } finally {
    inProgress.delete(analysisId);
  }
}

async function attemptsExhausted(analysisId) {
  const row = await pool.query('SELECT attempts FROM analyses WHERE id=$1', [analysisId]);
  return (row.rows[0]?.attempts || 0) >= MAX_ATTEMPTS;
}

// Background reconciliation: PENDING analyses are retried until they complete,
// fail with a business error, or reach MAX_ATTEMPTS.
async function reconcilePending() {
  let rows;
  try {
    ({ rows } = await pool.query(
      `SELECT id, cv_id, jd_id FROM analyses
       WHERE status='PENDING' AND updated_at < NOW() - INTERVAL '10 seconds'
       ORDER BY updated_at LIMIT 5`
    ));
  } catch (error) {
    console.error('Reconcile query failed:', error.message);
    return;
  }
  for (const row of rows) {
    try {
      await runAnalysis(row.id, row.cv_id, row.jd_id);
      console.log(`Reconciled analysis ${row.id}: COMPLETED`);
    } catch (error) {
      console.log(`Reconcile analysis ${row.id}: ${error.analysisStatus || 'skipped'} (${error.message})`);
    }
  }
}

async function createAiRecommendations(result, jd, existingRecommendations = [], additional = false) {
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.AI_TIMEOUT_MS || 180000));
  const improvementRequirements = (result.improvementRequirements || result.missingRequirements).slice(0, 20);
  const gapsByName = new Map(improvementRequirements.map(item => [normalizeText(item.name), item]));
  const existingTitles = existingRecommendations.map(item => typeof item === 'string' ? item : item?.title).filter(Boolean);
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        temperature: additional ? 0.65 : 0.3,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'Bạn là cố vấn học tập nghề nghiệp. Viết TOÀN BỘ title, action và duration bằng tiếng Việt tự nhiên; giữ nguyên tên công nghệ bằng tiếng Anh. Chỉ đề xuất lộ trình học và bài tập thực hành thực tế cho các yêu cầu còn thiếu được cung cấp. Không khẳng định ứng viên đã biết kỹ năng đó. Tuyệt đối không bịa tên khóa học, tổ chức, chứng chỉ, nhà cung cấp hoặc URL cụ thể; link khóa học/video sẽ được hệ thống bổ sung riêng. Đưa ra bước học cụ thể và sản phẩm có thể đưa vào portfolio. Mỗi mục phải gắn với đúng một requirement trong danh sách. duration là ước tính thận trọng dạng "2-4 weeks" hoặc null. Chỉ trả JSON theo mẫu: {"recommendations":[{"requirement":"tên yêu cầu","title":"tiêu đề tiếng Việt","action":"các bước thực hiện bằng tiếng Việt","duration":"2-4 weeks hoặc null"}]}.'
          },
          {
            role: 'user',
            content: JSON.stringify({
              request: additional
                ? 'Generate up to five additional, meaningfully different suggestions. Avoid every existing title; prefer uncovered gaps and otherwise propose a different way to learn or demonstrate a listed gap.'
                : 'Generate one useful recommendation for each listed gap.',
              jobTitle: jd.title,
              missingRequirements: improvementRequirements,
              existingRecommendationTitles: additional ? existingTitles : []
            })
          }
        ]
      })
    });
    if (!response.ok) throw new Error(`AI provider returned HTTP ${response.status}`);
    const payload = await response.json();
    const parsed = JSON.parse(payload.choices?.[0]?.message?.content || '{}');
    if (!Array.isArray(parsed.recommendations)) {
      throw new Error('AI provider returned an invalid recommendations array');
    }
    const seenTitles = new Set(existingTitles.map(normalizeText));
    const recommendations = [];
    for (const [index, raw] of parsed.recommendations.entries()) {
      const item = typeof raw === 'string' ? { title: raw, action: raw } : raw;
      if (!item || typeof item !== 'object') continue;
      const requirement = gapsByName.get(normalizeText(item.requirement))
        || improvementRequirements[index % Math.max(1, improvementRequirements.length)];
      if (!requirement) continue;
      const fallback = buildRuleBasedRecommendations([requirement])[0];
      const suggestedTitle = typeof item.title === 'string' ? item.title.trim() : '';
      const suggestedAction = typeof item.action === 'string' ? item.action.trim() : '';
      const title = containsVietnamese(suggestedTitle) ? suggestedTitle : fallback.title;
      const action = containsVietnamese(suggestedAction) ? suggestedAction : fallback.action;
      if (!title || !action || seenTitles.has(normalizeText(title))) continue;
      recommendations.push({
        requirement: requirement.name,
        category: requirement.category,
        priority: requirement.priority,
        title,
        action,
        duration: localizeDuration(item.duration),
        source: process.env.OPENAI_MODEL || 'AI',
        resources: learningResources(requirement)
      });
      seenTitles.add(normalizeText(title));
      if (recommendations.length >= (additional ? 5 : 20)) break;
    }
    if (!additional) {
      const coveredRequirements = new Set(recommendations.map(item => normalizeText(item.requirement)));
      for (const requirement of improvementRequirements) {
        if (recommendations.length >= 20) break;
        const key = normalizeText(requirement.name);
        if (coveredRequirements.has(key)) continue;
        const fallback = buildRuleBasedRecommendations([requirement])[0];
        fallback.source = 'rule-based-fallback';
        recommendations.push(fallback);
        coveredRequirements.add(key);
      }
    }
    if (!recommendations.length) throw new Error('AI provider returned no unique recommendation');
    return recommendations;
  } catch (cause) {
    const error = new Error('AI recommendations could not be generated', { cause });
    error.code = 'AI_RECOMMENDATION_FAILED';
    error.status = 502;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function validId(id) {
  return /^[1-9]\d*$/.test(id);
}

app.get('/health', async (_req, res) => {
  const dependencies = http.breakers();
  try {
    await pool.query('SELECT 1');
    res.json({ service: 'analysis-service', status: 'ok', database: 'ok', circuitBreakers: dependencies });
  } catch (error) {
    console.error('Analysis health check failed:', error.message);
    res.status(503).json({ service: 'analysis-service', status: 'degraded', database: 'unavailable', circuitBreakers: dependencies });
  }
});

function sendFlowError(res, error, analysisId) {
  if (error.code === 'ANALYSIS_IN_PROGRESS') {
    return res.status(409).json({ error: 'ANALYSIS_IN_PROGRESS', analysisId, message: 'Phân tích này đang được xử lý.' });
  }
  const { status, code, message } = describeError(error);
  return res.status(status).json({
    error: code,
    analysisId: analysisId || null,
    status: analysisId ? (error.analysisStatus || 'PENDING') : undefined,
    message
  });
}

app.post('/analyses', async (req, res) => {
  const cvId = Number(req.body?.cvId);
  const jdId = Number(req.body?.jdId);
  if (!Number.isInteger(cvId) || cvId <= 0 || !Number.isInteger(jdId) || jdId <= 0) {
    return res.status(400).json({ error: 'INVALID_ANALYSIS_INPUT', message: 'cvId và jdId phải là số nguyên dương' });
  }

  let analysisId;
  try {
    const created = await pool.query(
      'INSERT INTO analyses(cv_id,jd_id,status) VALUES($1,$2,$3) RETURNING id',
      [cvId, jdId, 'PENDING']
    );
    analysisId = created.rows[0].id;
    const saved = await runAnalysis(analysisId, cvId, jdId);
    return res.status(201).json(saved);
  } catch (error) {
    console.error('Analysis creation failed:', error.message);
    return sendFlowError(res, error, analysisId);
  }
});

app.post('/analyses/:id/retry', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'INVALID_ANALYSIS_ID' });
  try {
    const existing = await pool.query('SELECT id,cv_id,jd_id,status FROM analyses WHERE id=$1', [req.params.id]);
    if (!existing.rowCount) return res.status(404).json({ error: 'ANALYSIS_NOT_FOUND' });
    const record = existing.rows[0];
    if (record.status === 'COMPLETED') {
      return res.status(409).json({ error: 'ANALYSIS_ALREADY_COMPLETED', message: 'Phân tích đã hoàn tất, không cần chạy lại.' });
    }
    await pool.query('UPDATE analyses SET status=$1, attempts=0 WHERE id=$2', ['PENDING', record.id]);
    const saved = await runAnalysis(record.id, record.cv_id, record.jd_id);
    return res.json(saved);
  } catch (error) {
    console.error('Analysis retry failed:', error.message);
    return sendFlowError(res, error, Number(req.params.id));
  }
});

app.get('/analyses', async (_req, res) => {
  try {
    const result = await pool.query('SELECT * FROM analyses ORDER BY id DESC');
    res.json(result.rows);
  } catch (error) {
    console.error('Analysis listing failed:', error.message);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

app.get('/analyses/:id', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'INVALID_ANALYSIS_ID' });
  try {
    const result = await pool.query('SELECT * FROM analyses WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'ANALYSIS_NOT_FOUND' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Analysis lookup failed:', error.message);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

app.get('/analyses/:id/skill-gaps', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'INVALID_ANALYSIS_ID' });
  try {
    const result = await pool.query('SELECT id,status,result FROM analyses WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'ANALYSIS_NOT_FOUND' });
    if (result.rows[0].status !== 'COMPLETED') {
      return res.status(409).json({ error: 'ANALYSIS_NOT_COMPLETED', status: result.rows[0].status });
    }
    res.json({
      analysisId: result.rows[0].id,
      missingSkills: result.rows[0].result.missingSkills || [],
      missingRequirements: result.rows[0].result.missingRequirements || [],
      improvementRequirements: result.rows[0].result.improvementRequirements || result.rows[0].result.missingRequirements || []
    });
  } catch (error) {
    console.error('Analysis skill gap lookup failed:', error.message);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

app.get('/analyses/:id/recommendations', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'INVALID_ANALYSIS_ID' });
  try {
    const result = await pool.query('SELECT id,status,result FROM analyses WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'ANALYSIS_NOT_FOUND' });
    if (result.rows[0].status !== 'COMPLETED') {
      return res.status(409).json({ error: 'ANALYSIS_NOT_COMPLETED', status: result.rows[0].status });
    }
    res.json({
      analysisId: result.rows[0].id,
      recommendations: result.rows[0].result.recommendations || [],
      recommendationProvider: result.rows[0].result.recommendationProvider
    });
  } catch (error) {
    console.error('Analysis recommendations lookup failed:', error.message);
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
});

app.post('/analyses/:id/recommendations/more', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'INVALID_ANALYSIS_ID' });
  try {
    const existing = await pool.query('SELECT id,jd_id,status,result FROM analyses WHERE id=$1', [req.params.id]);
    if (!existing.rowCount) return res.status(404).json({ error: 'ANALYSIS_NOT_FOUND' });
    if (existing.rows[0].status !== 'COMPLETED') {
      return res.status(409).json({ error: 'ANALYSIS_NOT_COMPLETED', status: existing.rows[0].status });
    }
    const result = existing.rows[0].result;
    const improvementRequirements = result.improvementRequirements || result.missingRequirements || [];
    if (!improvementRequirements.length) {
      return res.status(409).json({ error: 'NO_SKILL_GAPS', message: 'CV đã đáp ứng các yêu cầu được trích xuất.' });
    }
    let additions;
    if (process.env.OPENAI_API_KEY) {
      const jd = await getWithRetry(`${jdBase}/jds/${existing.rows[0].jd_id}`);
      additions = await createAiRecommendations(result, jd, result.recommendations || [], true);
    } else {
      additions = buildMoreRecommendations(improvementRequirements, result.recommendations || []);
    }
    if (!additions.length) {
      return res.status(409).json({
        error: 'NO_MORE_UNIQUE_RECOMMENDATIONS',
        message: 'Đã hiển thị các hướng đề xuất hiện có cho những yêu cầu còn thiếu.'
      });
    }
    result.recommendations = [...(result.recommendations || []), ...additions];
    if (process.env.OPENAI_API_KEY) result.recommendationProvider = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const saved = await pool.query(
      'UPDATE analyses SET result=$1, updated_at=NOW() WHERE id=$2 RETURNING id,result',
      [JSON.stringify(result), req.params.id]
    );
    return res.json({
      analysisId: saved.rows[0].id,
      added: additions,
      recommendations: saved.rows[0].result.recommendations,
      recommendationProvider: result.recommendationProvider
    });
  } catch (error) {
    console.error('Additional recommendation generation failed:', error);
    const { status, code } = describeError(error);
    return res.status(status).json({
      error: code,
      message: error.code === 'AI_RECOMMENDATION_FAILED'
        ? 'Không thể tạo thêm đề xuất bằng AI. Vui lòng thử lại sau.'
        : status === 404
          ? 'JD của phân tích này không còn tồn tại.'
          : 'Không thể tải dữ liệu JD hoặc service phụ thuộc đang không khả dụng.'
    });
  }
});

init().then(() => {
  app.listen(port, () => console.log(`Analysis Service listening on ${port}`));
  if (RECONCILE_INTERVAL_MS > 0) setInterval(reconcilePending, RECONCILE_INTERVAL_MS).unref();
})
  .catch(error => {
    console.error('Analysis DB init failed', error);
    process.exit(1);
  });
