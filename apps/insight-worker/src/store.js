// PostgreSQL storage for insight-worker (its own database: insight_db).
// processed_messages.message_id is the PRIMARY KEY that makes the consumer idempotent.
function createStore(pool) {
  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS processed_messages (
      message_id TEXT PRIMARY KEY,
      analysis_id INTEGER NOT NULL,
      processed_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS skill_demand (
      skill_key TEXT PRIMARY KEY,
      skill TEXT NOT NULL,
      missing_count INTEGER NOT NULL DEFAULT 0,
      last_seen_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS analysis_scores (
      analysis_id INTEGER PRIMARY KEY,
      match_score INTEGER,
      role_alignment TEXT,
      recorded_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS insight_counters (
      name TEXT PRIMARY KEY,
      value BIGINT NOT NULL DEFAULT 0
    )`);
  }

  // Applies one event exactly once. Returns { duplicate: true } when messageId was already processed.
  async function recordOnce(event) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        'INSERT INTO processed_messages(message_id, analysis_id) VALUES($1,$2) ON CONFLICT (message_id) DO NOTHING RETURNING message_id',
        [event.messageId, event.analysisId]
      );
      if (!inserted.rowCount) {
        await client.query(
          `INSERT INTO insight_counters(name, value) VALUES('duplicates_skipped', 1)
           ON CONFLICT (name) DO UPDATE SET value = insight_counters.value + 1`
        );
        await client.query('COMMIT');
        return { duplicate: true };
      }
      const skills = [...new Map(event.missingSkills.map(skill => [skill.trim().toLowerCase(), skill.trim()])).entries()]
        .filter(([key]) => key);
      for (const [key, skill] of skills) {
        await client.query(
          `INSERT INTO skill_demand(skill_key, skill, missing_count) VALUES($1,$2,1)
           ON CONFLICT (skill_key) DO UPDATE SET missing_count = skill_demand.missing_count + 1, last_seen_at = NOW()`,
          [key, skill]
        );
      }
      await client.query(
        `INSERT INTO analysis_scores(analysis_id, match_score, role_alignment) VALUES($1,$2,$3)
         ON CONFLICT (analysis_id) DO UPDATE SET match_score = EXCLUDED.match_score, role_alignment = EXCLUDED.role_alignment`,
        [event.analysisId, event.matchScore ?? null, event.roleAlignment || null]
      );
      await client.query('COMMIT');
      return { duplicate: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function skillDemand(limit = 10) {
    const { rows } = await pool.query(
      'SELECT skill, missing_count AS "missingCount", last_seen_at AS "lastSeenAt" FROM skill_demand ORDER BY missing_count DESC, skill LIMIT $1',
      [limit]
    );
    return rows;
  }

  async function summary() {
    const { rows: [row] } = await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM processed_messages) AS "processedMessages",
      (SELECT COALESCE(MAX(value), 0)::int FROM insight_counters WHERE name = 'duplicates_skipped') AS "duplicatesSkipped",
      (SELECT COUNT(*)::int FROM analysis_scores) AS "analysesCounted",
      (SELECT ROUND(AVG(match_score))::int FROM analysis_scores) AS "averageMatchScore"`);
    return row;
  }

  async function processedMessage(messageId) {
    const { rows } = await pool.query('SELECT message_id AS "messageId", analysis_id AS "analysisId", processed_at AS "processedAt" FROM processed_messages WHERE message_id=$1', [messageId]);
    return rows[0] || null;
  }

  return { init, processedMessage, recordOnce, skillDemand, summary };
}

module.exports = { createStore };
