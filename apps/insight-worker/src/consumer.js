// Message handler for analysis.completed events.
// - Idempotent: store.recordOnce() records messageId and applies the event in ONE transaction;
//   a messageId seen before is acknowledged and skipped (no double counting).
// - Retry: a failure is re-sent to the retry queue with x-retry-count + 1 (delayed by TTL).
// - DLQ: after maxRetries failures the message is rejected (nack, requeue=false) and
//   RabbitMQ dead-letters it to insight.analysis-completed.dlq.
const { RETRY_QUEUE } = require('./topology');

class InvalidEventError extends Error {}

function parseEvent(msg) {
  let event;
  try {
    event = JSON.parse(msg.content.toString('utf8'));
  } catch {
    throw new InvalidEventError('Body is not valid JSON');
  }
  const messageId = msg.properties?.messageId || event?.messageId;
  if (!messageId || typeof messageId !== 'string') throw new InvalidEventError('Missing messageId');
  if (event.type !== 'analysis.completed') throw new InvalidEventError(`Unsupported event type: ${event.type}`);
  if (!Number.isInteger(event.analysisId) || event.analysisId <= 0) throw new InvalidEventError('analysisId must be a positive integer');
  if (!Array.isArray(event.missingSkills) || !event.missingSkills.every(skill => typeof skill === 'string')) {
    throw new InvalidEventError('missingSkills must be an array of strings');
  }
  if (event.matchScore !== null && event.matchScore !== undefined && !Number.isFinite(event.matchScore)) {
    throw new InvalidEventError('matchScore must be a number');
  }
  return { ...event, messageId };
}

function createConsumer({ channel, store, maxRetries = 3, log = line => console.log(JSON.stringify(line)) }) {
  const stats = { processed: 0, duplicates: 0, retried: 0, deadLettered: 0 };

  async function handle(msg) {
    if (!msg) return;
    const retryCount = Number(msg.properties?.headers?.['x-retry-count'] || 0);
    try {
      const event = parseEvent(msg);
      const { duplicate } = await store.recordOnce(event);
      if (duplicate) {
        stats.duplicates += 1;
        log({ event: 'message_duplicate_skipped', messageId: event.messageId, analysisId: event.analysisId });
      } else {
        stats.processed += 1;
        log({ event: 'message_processed', messageId: event.messageId, analysisId: event.analysisId, missingSkills: event.missingSkills.length });
      }
      channel.ack(msg);
    } catch (error) {
      const reason = error.message;
      if (retryCount < maxRetries) {
        stats.retried += 1;
        channel.sendToQueue(RETRY_QUEUE, msg.content, {
          ...msg.properties,
          persistent: true,
          headers: { ...(msg.properties?.headers || {}), 'x-retry-count': retryCount + 1, 'x-last-error': reason }
        });
        channel.ack(msg);
        log({ event: 'message_retry_scheduled', messageId: msg.properties?.messageId || null, attempt: retryCount + 1, maxRetries, reason });
      } else {
        stats.deadLettered += 1;
        channel.nack(msg, false, false);
        log({ event: 'message_dead_lettered', messageId: msg.properties?.messageId || null, attempts: retryCount + 1, reason });
      }
    }
  }

  return { handle, stats };
}

module.exports = { InvalidEventError, createConsumer, parseEvent };
