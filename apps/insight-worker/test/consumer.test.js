const test = require('node:test');
const assert = require('node:assert/strict');
const { createConsumer, parseEvent } = require('../src/consumer');
const { RETRY_QUEUE } = require('../src/topology');

function fakeChannel() {
  const calls = { ack: [], nack: [], sent: [] };
  return {
    calls,
    ack: msg => calls.ack.push(msg),
    nack: (msg, allUpTo, requeue) => calls.nack.push({ msg, requeue }),
    sendToQueue: (queue, content, options) => calls.sent.push({ queue, content, options })
  };
}

// In-memory store with the same contract as store.recordOnce(): processes a messageId once.
function memoryStore() {
  const seen = new Set();
  const demand = new Map();
  return {
    demand,
    async recordOnce(event) {
      if (seen.has(event.messageId)) return { duplicate: true };
      seen.add(event.messageId);
      for (const skill of event.missingSkills) demand.set(skill, (demand.get(skill) || 0) + 1);
      return { duplicate: false };
    }
  };
}

const message = (body, properties = {}) => ({ content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), properties });
const valid = { type: 'analysis.completed', analysisId: 7, matchScore: 94, missingSkills: ['Kubernetes'] };

test('a valid event is processed and acknowledged', async () => {
  const channel = fakeChannel();
  const store = memoryStore();
  const consumer = createConsumer({ channel, store, log: () => {} });
  await consumer.handle(message(valid, { messageId: 'analysis.completed:7' }));
  assert.equal(channel.calls.ack.length, 1);
  assert.equal(store.demand.get('Kubernetes'), 1);
  assert.equal(consumer.stats.processed, 1);
});

test('idempotent: the same messageId delivered twice is counted once', async () => {
  const channel = fakeChannel();
  const store = memoryStore();
  const consumer = createConsumer({ channel, store, log: () => {} });
  await consumer.handle(message(valid, { messageId: 'analysis.completed:7' }));
  await consumer.handle(message(valid, { messageId: 'analysis.completed:7' }));
  assert.equal(store.demand.get('Kubernetes'), 1);
  assert.equal(consumer.stats.duplicates, 1);
  assert.equal(channel.calls.ack.length, 2, 'the duplicate is acknowledged so it is not redelivered');
});

test('a failing message is sent to the retry queue with x-retry-count + 1', async () => {
  const channel = fakeChannel();
  const consumer = createConsumer({ channel, store: memoryStore(), maxRetries: 3, log: () => {} });
  await consumer.handle(message({ ...valid, analysisId: 'abc' }, { messageId: 'poison', headers: { 'x-retry-count': 1 } }));
  assert.equal(channel.calls.sent.length, 1);
  assert.equal(channel.calls.sent[0].queue, RETRY_QUEUE);
  assert.equal(channel.calls.sent[0].options.headers['x-retry-count'], 2);
  assert.match(channel.calls.sent[0].options.headers['x-last-error'], /analysisId/);
  assert.equal(channel.calls.ack.length, 1);
  assert.equal(channel.calls.nack.length, 0);
});

test('after maxRetries the message is rejected without requeue so it is dead-lettered to the DLQ', async () => {
  const channel = fakeChannel();
  const consumer = createConsumer({ channel, store: memoryStore(), maxRetries: 3, log: () => {} });
  await consumer.handle(message('not json', { messageId: 'poison', headers: { 'x-retry-count': 3 } }));
  assert.equal(channel.calls.sent.length, 0);
  assert.deepEqual(channel.calls.nack.map(item => item.requeue), [false]);
  assert.equal(consumer.stats.deadLettered, 1);
});

test('a database error is retried, not lost', async () => {
  const channel = fakeChannel();
  const store = { recordOnce: async () => { throw new Error('connection terminated'); } };
  const consumer = createConsumer({ channel, store, maxRetries: 3, log: () => {} });
  await consumer.handle(message(valid, { messageId: 'analysis.completed:8' }));
  assert.equal(channel.calls.sent[0].options.headers['x-retry-count'], 1);
});

test('parseEvent validates the contract', () => {
  assert.equal(parseEvent(message(valid, { messageId: 'm1' })).messageId, 'm1');
  assert.throws(() => parseEvent(message(valid)), /messageId/);
  assert.throws(() => parseEvent(message({ ...valid, type: 'other' }, { messageId: 'm' })), /Unsupported/);
  assert.throws(() => parseEvent(message({ ...valid, missingSkills: 'x' }, { messageId: 'm' })), /missingSkills/);
});
