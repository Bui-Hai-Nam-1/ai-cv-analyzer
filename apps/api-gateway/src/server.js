const express = require('express');
const path = require('node:path');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app = express();
const port = process.env.PORT || 8080;

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req, res) => res.json({ service: 'api-gateway', status: 'ok' }));

// Aggregated health of every downstream service (and its database), checked in parallel.
const upstreams = {
  'cv-service': process.env.CV_SERVICE_URL || 'http://localhost:3001',
  'jd-service': process.env.JD_SERVICE_URL || 'http://localhost:3002',
  'analysis-service': process.env.ANALYSIS_SERVICE_URL || 'http://localhost:3003'
};
app.get('/health/services', async (_req, res) => {
  const checks = await Promise.all(Object.entries(upstreams).map(async ([name, base]) => {
    const started = Date.now();
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await response.json().catch(() => ({}));
      return [name, { status: response.ok ? 'up' : 'degraded', database: body.database || 'unknown', httpStatus: response.status, latencyMs: Date.now() - started }];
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

app.listen(port, () => console.log(`API Gateway listening on ${port}`));
