const express = require('express');
const path = require('node:path');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { accessLog, bodySizeLimit, checkServices, rateLimit, requestId } = require('./policies');

const app = express();
const port = process.env.PORT || 8080;
const proxyTimeout = Number(process.env.PROXY_TIMEOUT_MS || 190000);
const services = {
  'cv-service': process.env.CV_SERVICE_URL || 'http://localhost:3001',
  'jd-service': process.env.JD_SERVICE_URL || 'http://localhost:3002',
  'analysis-service': process.env.ANALYSIS_SERVICE_URL || 'http://localhost:3003'
};

app.set('trust proxy', false);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req, res) => res.json({ service: 'api-gateway', status: 'ok' }));
app.get('/health/services', async (_req, res) => {
  const report = await checkServices(services, { timeoutMs: Number(process.env.HEALTH_TIMEOUT_MS || 2000) });
  res.status(report.status === 'ok' ? 200 : 503).json({ gateway: 'ok', ...report });
});

// Policies applied to every API call before routing.
app.use('/api', requestId());
app.use('/api', accessLog());
app.use('/api', rateLimit({
  limit: Number(process.env.RATE_LIMIT_PER_MINUTE || 120),
  windowMs: 60000
}));
app.use('/api', bodySizeLimit({ maxBytes: Number(process.env.MAX_BODY_BYTES || 11 * 1024 * 1024) }));

function route(mountPath, target, upstreamBasePath) {
  app.use(mountPath, createProxyMiddleware({
    target,
    changeOrigin: true,
    // Express removes the mounted prefix before proxy middleware receives req.url.
    pathRewrite: (requestPath) => `${upstreamBasePath}${requestPath === '/' ? '' : requestPath}`,
    proxyTimeout,
    timeout: proxyTimeout,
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

// The gateway does not retry: POST requests are not idempotent, and
// Analysis Service already retries its own reads of CV/JD.
route('/api/cvs', services['cv-service'], '/cvs');
route('/api/jds', services['jd-service'], '/jds');
route('/api/analyses', services['analysis-service'], '/analyses');
route('/api/analysis', services['analysis-service'], '/analyses');

app.use('/api', (_req, res) => res.status(404).json({ error: 'ROUTE_NOT_FOUND' }));

app.listen(port, () => console.log(`API Gateway listening on ${port}`));
