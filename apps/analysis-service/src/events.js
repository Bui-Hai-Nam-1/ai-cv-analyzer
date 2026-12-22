// Publishes "analysis.completed" events to RabbitMQ with a transactional outbox.
//
// 1. enqueueAnalysisCompleted() inserts the event into analysis_outbox inside the SAME
//    transaction that marks the analysis COMPLETED, so an event is never lost and never
//    sent for an analysis that was rolled back.
// 2. A background loop publishes unpublished rows with publisher confirms and marks them
//    published. If RabbitMQ is down the rows simply wait; the analysis API is not affected.
// Delivery is at-least-once (a crash between publish and mark re-sends the row), which is
// why the consumer (insight-worker) is idempotent on messageId.
const amqp = require('amqplib');

const EXCHANGE = process.env.EVENTS_EXCHANGE || 'careerlens.events';
const ROUTING_KEY = 'analysis.completed';
const FLUSH_INTERVAL_MS = Number(process.env.OUTBOX_FLUSH_INTERVAL_MS || 2000);

const state = { enabled: Boolean(process.env.RABBITMQ_URL), connected: false, published: 0, lastError: null };
let pool;
let connection;
let channel;
let timer;
let flushing = false;

function buildAnalysisCompletedEvent(analysis) {
  const result = analysis.result || {};
  return {
    messageId: `analysis.completed:${analysis.id}`,
    type: ROUTING_KEY,
    occurredAt: new Date(analysis.updated_at || Date.now()).toISOString(),
    analysisId: analysis.id,
    cvId: analysis.cv_id,
    jdId: analysis.jd_id,
    matchScore: result.matchScore ?? null,
    roleAlignment: result.roleAlignment?.label || null,
    missingSkills: Array.isArray(result.missingSkills) ? result.missingSkills : [],
    missingRequirements: (result.missingRequirements || []).map(item => ({ name: item.name, priority: item.priority, category: item.category }))
  };
}

async function enqueueAnalysisCompleted(client, analysis) {
  const event = buildAnalysisCompletedEvent(analysis);
  await client.query(
    `INSERT INTO analysis_outbox(message_id, routing_key, payload) VALUES($1,$2,$3)
     ON CONFLICT (message_id) DO NOTHING`,
    [event.messageId, ROUTING_KEY, JSON.stringify(event)]
  );
  return event;
}

async function connect() {
  if (channel) return channel;
  connection = await amqp.connect(process.env.RABBITMQ_URL);
  connection.on('error', error => { state.lastError = error.message; });
  connection.on('close', () => { connection = null; channel = null; state.connected = false; });
  channel = await connection.createConfirmChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  state.connected = true;
  state.lastError = null;
  console.log(JSON.stringify({ event: 'rabbitmq_connected', exchange: EXCHANGE }));
  return channel;
}

async function flush() {
  if (!state.enabled || flushing || !pool) return;
  flushing = true;
  try {
    const { rows } = await pool.query(
      'SELECT id, message_id, routing_key, payload FROM analysis_outbox WHERE published_at IS NULL ORDER BY id LIMIT 50'
    );
    if (!rows.length) return;
    const ch = await connect();
    for (const row of rows) {
      ch.publish(EXCHANGE, row.routing_key, Buffer.from(JSON.stringify(row.payload)), {
        persistent: true,
        messageId: row.message_id,
        type: row.routing_key,
        contentType: 'application/json',
        timestamp: Math.floor(Date.now() / 1000)
      });
    }
    await ch.waitForConfirms();
    await pool.query('UPDATE analysis_outbox SET published_at=NOW() WHERE id = ANY($1::int[])', [rows.map(row => row.id)]);
    state.published += rows.length;
  } catch (error) {
    state.lastError = error.message;
    state.connected = false;
    channel = null;
    if (connection) connection.close().catch(() => {});
    connection = null;
  } finally {
    flushing = false;
  }
}

async function start(dbPool) {
  pool = dbPool;
  await pool.query(`CREATE TABLE IF NOT EXISTS analysis_outbox (
    id SERIAL PRIMARY KEY,
    message_id TEXT NOT NULL UNIQUE,
    routing_key TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    published_at TIMESTAMPTZ
  )`);
  if (!state.enabled) {
    console.log(JSON.stringify({ event: 'rabbitmq_disabled', reason: 'RABBITMQ_URL is not set' }));
    return;
  }
  timer = setInterval(flush, FLUSH_INTERVAL_MS);
  timer.unref();
  flush();
}

function flushSoon() {
  if (state.enabled) setImmediate(flush);
}

function status() {
  return { broker: state.enabled ? (state.connected ? 'connected' : 'disconnected') : 'disabled', published: state.published, lastError: state.lastError };
}

module.exports = { buildAnalysisCompletedEvent, enqueueAnalysisCompleted, flush, flushSoon, start, status };
