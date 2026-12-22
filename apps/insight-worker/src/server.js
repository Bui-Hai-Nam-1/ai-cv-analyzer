const express = require('express');
const amqp = require('amqplib');
const { Pool } = require('pg');
const { DLQ, QUEUE, RETRY_QUEUE, assertTopology } = require('./topology');
const { createConsumer } = require('./consumer');
const { createStore } = require('./store');

const port = Number(process.env.PORT || 3004);
const rabbitUrl = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const maxRetries = Number(process.env.MAX_RETRIES || 3);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const store = createStore(pool);
const log = line => console.log(JSON.stringify({ time: new Date().toISOString(), service: 'insight-worker', ...line }));

let connection;
let channel;
let consumer;
const broker = { status: 'connecting', lastError: null };

async function connectRabbit() {
  for (let attempt = 1; ; attempt++) {
    try {
      connection = await amqp.connect(rabbitUrl);
      connection.on('close', () => {
        broker.status = 'disconnected';
        log({ event: 'rabbitmq_disconnected' });
        setTimeout(connectRabbit, 2000);
      });
      connection.on('error', error => { broker.lastError = error.message; });
      channel = await connection.createChannel();
      await assertTopology(channel);
      await channel.prefetch(10);
      consumer = createConsumer({ channel, store, maxRetries, log });
      await channel.consume(QUEUE, msg => consumer.handle(msg), { noAck: false });
      broker.status = 'connected';
      broker.lastError = null;
      log({ event: 'consumer_started', queue: QUEUE, retryQueue: RETRY_QUEUE, dlq: DLQ, maxRetries });
      return;
    } catch (error) {
      broker.status = 'connecting';
      broker.lastError = error.message;
      log({ event: 'rabbitmq_connect_failed', attempt, error: error.message });
      await new Promise(resolve => setTimeout(resolve, Math.min(5000, 500 * attempt)));
    }
  }
}

async function queueDepths() {
  if (!channel) return null;
  const [main, retry, dlq] = await Promise.all([QUEUE, RETRY_QUEUE, DLQ].map(name => channel.checkQueue(name)));
  return {
    [QUEUE]: { messages: main.messageCount, consumers: main.consumerCount },
    [RETRY_QUEUE]: { messages: retry.messageCount },
    [DLQ]: { messages: dlq.messageCount }
  };
}

const app = express();

app.get('/health', async (_req, res) => {
  let database = 'ok';
  try { await pool.query('SELECT 1'); } catch { database = 'unavailable'; }
  const ok = database === 'ok' && broker.status === 'connected';
  res.status(ok ? 200 : 503).json({ service: 'insight-worker', status: ok ? 'ok' : 'degraded', database, broker: broker.status, lastError: broker.lastError });
});

app.get('/insights/summary', async (_req, res) => {
  try {
    res.json({ ...(await store.summary()), consumer: consumer?.stats || null, queues: await queueDepths() });
  } catch (error) {
    log({ event: 'summary_failed', error: error.message });
    res.status(503).json({ error: 'INSIGHTS_UNAVAILABLE' });
  }
});

app.get('/insights/skill-demand', async (req, res) => {
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
  try {
    res.json({ skills: await store.skillDemand(limit) });
  } catch (error) {
    res.status(503).json({ error: 'INSIGHTS_UNAVAILABLE' });
  }
});

app.get('/insights/messages/:messageId', async (req, res) => {
  const row = await store.processedMessage(req.params.messageId).catch(() => undefined);
  if (row === undefined) return res.status(503).json({ error: 'INSIGHTS_UNAVAILABLE' });
  if (!row) return res.status(404).json({ error: 'MESSAGE_NOT_PROCESSED' });
  return res.json(row);
});

// Peeks at dead-lettered messages without removing them (get, then nack with requeue).
app.get('/insights/dlq', async (_req, res) => {
  if (!connection) return res.status(503).json({ error: 'BROKER_UNAVAILABLE' });
  const peek = await connection.createChannel();
  const messages = [];
  try {
    for (let i = 0; i < 20; i++) {
      const msg = await peek.get(DLQ, { noAck: false });
      if (!msg) break;
      messages.push(msg);
    }
    res.json({
      queue: DLQ,
      count: messages.length,
      messages: messages.map(msg => ({
        messageId: msg.properties.messageId || null,
        retries: Number(msg.properties.headers?.['x-retry-count'] || 0),
        lastError: msg.properties.headers?.['x-last-error'] || null,
        deathReason: msg.properties.headers?.['x-death']?.[0]?.reason || null,
        body: msg.content.toString('utf8').slice(0, 300)
      }))
    });
  } finally {
    for (const msg of messages) peek.nack(msg, false, true);
    await peek.close().catch(() => {});
  }
});

async function main() {
  for (let attempt = 1; ; attempt++) {
    try { await store.init(); break; } catch (error) {
      log({ event: 'db_init_failed', attempt, error: error.message });
      if (attempt >= 20) process.exit(1);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  app.listen(port, () => log({ event: 'listening', port }));
  await connectRabbit();
}

main();
