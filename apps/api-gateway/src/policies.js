// Cross-cutting gateway policies. None of these contain business rules.
const crypto = require('node:crypto');

// Assigns or propagates X-Request-Id so one request can be traced across services.
function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const id = incoming && /^[\w-]{1,100}$/.test(incoming) ? incoming : crypto.randomUUID();
    req.headers['x-request-id'] = id;
    res.setHeader('X-Request-Id', id);
    next();
  };
}

// One JSON log line per API request (method, path, status, duration).
function accessLog({ write = line => console.log(line) } = {}) {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      write(JSON.stringify({
        time: new Date().toISOString(),
        requestId: req.headers['x-request-id'],
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - started) / 1000000n)
      }));
    });
    next();
  };
}

// Fixed-window rate limit per client IP.
function rateLimit({ limit = 120, windowMs = 60000, now = () => Date.now() } = {}) {
  const clients = new Map();
  return (req, res, next) => {
    if (limit <= 0) return next();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const current = now();
    let entry = clients.get(key);
    if (!entry || current - entry.start >= windowMs) {
      entry = { start: current, count: 0 };
      clients.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (entry.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((entry.start + windowMs - current) / 1000)));
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' });
    }
    if (clients.size > 10000) {
      for (const [ip, value] of clients) if (current - value.start >= windowMs) clients.delete(ip);
    }
    return next();
  };
}

// Rejects oversized bodies at the edge, before they are streamed to a service.
function bodySizeLimit({ maxBytes }) {
  return (req, res, next) => {
    const length = Number(req.get('content-length') || 0);
    if (length > maxBytes) {
      return res.status(413).json({ error: 'REQUEST_TOO_LARGE', message: `Kích thước request tối đa là ${Math.round(maxBytes / 1024 / 1024)} MB.` });
    }
    return next();
  };
}

// Readiness check that calls GET /health on each service with a short timeout.
async function checkServices(services, { timeoutMs = 2000, fetchImpl = (...args) => fetch(...args) } = {}) {
  const checks = await Promise.all(Object.entries(services).map(async ([name, baseUrl]) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      const response = await fetchImpl(`${baseUrl}/health`, { signal: controller.signal });
      return [name, { status: response.ok ? 'ok' : 'degraded', httpStatus: response.status, latencyMs: Date.now() - started }];
    } catch (error) {
      return [name, { status: error.name === 'AbortError' ? 'timeout' : 'unavailable', latencyMs: Date.now() - started }];
    } finally {
      clearTimeout(timer);
    }
  }));
  const result = Object.fromEntries(checks);
  return { status: Object.values(result).every(item => item.status === 'ok') ? 'ok' : 'degraded', services: result };
}

module.exports = { accessLog, bodySizeLimit, checkServices, rateLimit, requestId };
