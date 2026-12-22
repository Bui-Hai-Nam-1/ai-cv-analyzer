// Demo + self-check of the RabbitMQ side flow. Run inside the worker container:
//   docker compose exec insight-worker node src/demo.js
// 1. Publishes the SAME event twice (same messageId)  -> processed once, the copy is skipped.
// 2. Publishes a poison message (invalid payload)     -> retried MAX_RETRIES times, then lands in the DLQ.
// Exits with code 1 if the broker does not behave as expected (used by CI).
const amqp = require('amqplib');
const { Pool } = require('pg');
const { DLQ, EXCHANGE, ROUTING_KEY } = require('./topology');

const rabbitUrl = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const maxRetries = Number(process.env.MAX_RETRIES || 3);
const retryDelayMs = Number(process.env.RETRY_DELAY_MS || 1000);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = (cond, text) => { console.log(`${cond ? '  ✔' : '  ✖'} ${text}`); if (!cond) process.exitCode = 1; };

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const connection = await amqp.connect(rabbitUrl);
  const channel = await connection.createConfirmChannel();
  const run = Date.now();
  const counter = async () => Number((await pool.query("SELECT COALESCE(MAX(value),0) AS v FROM insight_counters WHERE name='duplicates_skipped'")).rows[0].v);

  console.log('\n[1] Consumer idempotent: gửi CÙNG một sự kiện 2 lần (cùng messageId)');
  const messageId = `analysis.completed:demo-${run}`;
  const event = { messageId, type: ROUTING_KEY, analysisId: 900000 + (run % 99999), cvId: 1, jdId: 1, matchScore: 80, roleAlignment: 'BE ↔ BE', missingSkills: ['Demo Skill'] };
  const duplicatesBefore = await counter();
  for (let i = 1; i <= 2; i++) {
    channel.publish(EXCHANGE, ROUTING_KEY, Buffer.from(JSON.stringify(event)), { persistent: true, messageId, contentType: 'application/json' });
    console.log(`  → publish lần ${i}: messageId=${messageId}`);
  }
  await channel.waitForConfirms();
  await sleep(1500);
  const processed = await pool.query('SELECT COUNT(*)::int AS n FROM processed_messages WHERE message_id=$1', [messageId]);
  const duplicatesAfter = await counter();
  ok(processed.rows[0].n === 1, `processed_messages có đúng 1 dòng cho messageId này (thực tế: ${processed.rows[0].n})`);
  ok(duplicatesAfter - duplicatesBefore === 1, `bản sao thứ 2 bị bỏ qua: duplicates_skipped tăng ${duplicatesAfter - duplicatesBefore}`);

  console.log(`\n[2] DLQ: gửi message lỗi (analysisId không hợp lệ) — thử lại ${maxRetries} lần rồi vào ${DLQ}`);
  const poisonId = `poison-${run}`;
  const before = (await channel.checkQueue(DLQ)).messageCount;
  channel.publish(EXCHANGE, ROUTING_KEY, Buffer.from(JSON.stringify({ type: ROUTING_KEY, analysisId: 'abc', missingSkills: [] })), { persistent: true, messageId: poisonId, contentType: 'application/json' });
  await channel.waitForConfirms();
  console.log(`  → publish messageId=${poisonId}; chờ ${maxRetries} lần retry (mỗi lần ~${retryDelayMs} ms)...`);
  let after = before;
  for (let i = 0; i < 30 && after === before; i++) { await sleep(500); after = (await channel.checkQueue(DLQ)).messageCount; }
  ok(after === before + 1, `${DLQ}: ${before} → ${after} message`);
  const peek = await channel.get(DLQ, { noAck: false });
  let found = peek;
  const held = [];
  while (found && found.properties.messageId !== poisonId) { held.push(found); found = await channel.get(DLQ, { noAck: false }); }
  if (found) {
    ok(Number(found.properties.headers['x-retry-count']) === maxRetries, `message trong DLQ đã được thử lại ${found.properties.headers['x-retry-count']} lần; lỗi cuối: "${found.properties.headers['x-last-error']}"`);
    held.push(found);
  }
  for (const msg of held) channel.nack(msg, false, true);
  await sleep(200);

  console.log(process.exitCode ? '\nKẾT QUẢ: CÓ KIỂM TRA THẤT BẠI' : '\nKẾT QUẢ: idempotent + retry + DLQ hoạt động đúng ✔');
  await connection.close();
  await pool.end();
}

main().catch(error => { console.error(error); process.exit(1); });
