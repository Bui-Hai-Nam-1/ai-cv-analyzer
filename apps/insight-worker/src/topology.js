// RabbitMQ topology for the analysis.completed side flow.
//
//   analysis-service --(topic exchange careerlens.events, key analysis.completed)--> insight.analysis-completed
//                                                                                    |  consumer fails
//                                     retry (TTL, then back to the main queue)  <----+  x-retry-count < MAX
//                                     careerlens.dlx --> insight.analysis-completed.dlq  (after MAX retries: nack)
const EXCHANGE = process.env.EVENTS_EXCHANGE || 'careerlens.events';
const DLX = 'careerlens.dlx';
const QUEUE = 'insight.analysis-completed';
const RETRY_QUEUE = `${QUEUE}.retry`;
const DLQ = `${QUEUE}.dlq`;
const ROUTING_KEY = 'analysis.completed';

async function assertTopology(channel, { retryDelayMs = Number(process.env.RETRY_DELAY_MS || 1000) } = {}) {
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  await channel.assertExchange(DLX, 'direct', { durable: true });
  // Dead-letter queue: messages land here when the main queue rejects them (nack, requeue=false).
  await channel.assertQueue(DLQ, { durable: true });
  await channel.bindQueue(DLQ, DLX, DLQ);
  await channel.assertQueue(QUEUE, {
    durable: true,
    arguments: { 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': DLQ }
  });
  await channel.bindQueue(QUEUE, EXCHANGE, ROUTING_KEY);
  // Retry queue: no consumer; a message waits retryDelayMs, then expires back into the main queue.
  await channel.assertQueue(RETRY_QUEUE, {
    durable: true,
    arguments: { 'x-message-ttl': retryDelayMs, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': QUEUE }
  });
}

module.exports = { DLQ, DLX, EXCHANGE, QUEUE, RETRY_QUEUE, ROUTING_KEY, assertTopology };
