const express = require('express');
const path = require('node:path');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { accessLog, bodySizeLimit, rateLimit, requestId } = require('./policies');
const { createAuth } = require('./auth');

const app = express();
const port = process.env.PORT || 8080;
const auth = createAuth();

// Cross-cutting policies for every request: trace id + one JSON access-log line.
app.use(requestId());
app.use(accessLog());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req, res) => res.json({ service: 'api-gateway', status: 'ok', auth: auth.config.enabled ? 'jwt' : 'disabled' }));

// Authentication (JWT). /health and the static UI stay public; every /api/* route requires a token.
app.post('/auth/login', express.json({ limit: '10kb' }), auth.login);
app.post('/auth/logout', auth.logout);
app.get('/auth/me', auth.me);
app.use('/api', rateLimit({ limit: Number(process.env.RATE_LIMIT_PER_MINUTE || 600) }));
app.use('/api', bodySizeLimit({ maxBytes: 11 * 1024 * 1024 }));
app.use('/api', auth.requireAuth);

// Aggregated health of every downstream service (and its database), checked in parallel.
const upstreams = {
  'cv-service': process.env.CV_SERVICE_URL || 'http://localhost:3001',
  'jd-service': process.env.JD_SERVICE_URL || 'http://localhost:3002',
  'analysis-service': process.env.ANALYSIS_SERVICE_URL || 'http://localhost:3003',
  'insight-worker': process.env.INSIGHT_SERVICE_URL || 'http://localhost:3004'
};
app.get('/health/services', async (_req, res) => {
  const checks = await Promise.all(Object.entries(upstreams).map(async ([name, base]) => {
    const started = Date.now();
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await response.json().catch(() => ({}));
      const details = {};
      if (body.circuitBreakers) details.circuitBreakers = body.circuitBreakers;
      if (body.messaging) details.messaging = body.messaging;
      if (body.broker) details.broker = body.broker;
      return [name, { status: response.ok ? 'up' : 'degraded', database: body.database || 'unknown', httpStatus: response.status, latencyMs: Date.now() - started, ...details }];
    } catch (error) {
      return [name, { status: 'down', database: 'unknown', error: error.name === 'TimeoutError' ? 'timeout' : 'unreachable', latencyMs: Date.now() - started }];
    }
  }));
  const services = Object.fromEntries(checks);
  const allUp = Object.values(services).every(item => item.status === 'up');
  res.status(allUp ? 200 : 503).json({ gateway: 'ok', status: allUp ? 'ok' : 'degraded', checkedAt: new Date().toISOString(), services });
});

function route(path, target, upstreamBasePath) {
  app.use(path, createProxyMiddleware({
    target,
    changeOrigin: true,
    // Express removes the mounted prefix before proxy middleware receives req.url.
    pathRewrite: (requestPath) => `${upstreamBasePath}${requestPath === '/' ? '' : requestPath}`, 
    proxyTimeout: Number(process.env.PROXY_TIMEOUT_MS || 190000),
    timeout: Number(process.env.PROXY_TIMEOUT_MS || 190000),
    on: {
      error: (error, _req, res) => {
        if (!res.headersSent) {
          const timedOut = ['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(error.code)
            || /timed?\s*out|timeout/i.test(error.message || '');
          res.status(timedOut ? 504 : 503).json({
            error: timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
            message: timedOut
              ? 'Dịch vụ phía sau phản hồi quá thời gian cho phép.'
              : 'Dịch vụ phía sau hiện không khả dụng'
          });
        }
      }
    }
  }));
}

route('/api/cvs', process.env.CV_SERVICE_URL || 'http://localhost:3001', '/cvs');
route('/api/jds', process.env.JD_SERVICE_URL || 'http://localhost:3002', '/jds');
route('/api/analyses', process.env.ANALYSIS_SERVICE_URL || 'http://localhost:3003', '/analyses');
route('/api/analysis', process.env.ANALYSIS_SERVICE_URL || 'http://localhost:3003', '/analyses');
route('/api/insights', process.env.INSIGHT_SERVICE_URL || 'http://localhost:3004', '/insights');

app.listen(port, () => console.log(`API Gateway listening on ${port}`));
