// JWT authentication at the API Gateway.
// - POST /auth/login  {username, password} -> signed HS256 access token. With setCookie: true (web UI)
//   it is also set as an HttpOnly cookie so file downloads and the PDF preview iframe work.
// - Every /api/* request must carry "Authorization: Bearer <token>" (or the cookie); otherwise 401.
// - The verified user is forwarded to the services as X-User-Id / X-User-Role headers.
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const COOKIE = 'careerlens_token';
const DEV_SECRET = 'careerlens-dev-secret-change-me';

function loadConfig(env = process.env) {
  const secret = env.JWT_SECRET || DEV_SECRET;
  if (secret === DEV_SECRET) console.warn(JSON.stringify({ event: 'jwt_dev_secret', message: 'JWT_SECRET is not set; using the development secret' }));
  return {
    enabled: env.AUTH_ENABLED !== 'false',
    secret,
    expiresIn: env.JWT_EXPIRES_IN || '1h',
    issuer: 'careerlens-gateway',
    users: parseUsers(env.AUTH_USERS || 'admin:admin123:admin,demo:demo123:user')
  };
}

// AUTH_USERS="name:password:role,name2:password2:role2"
function parseUsers(value) {
  return new Map(String(value).split(',').map(entry => entry.trim()).filter(Boolean).map(entry => {
    const [username, password, role = 'user'] = entry.split(':');
    return [username, { username, password, role }];
  }));
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readToken(req) {
  const header = req.get('authorization') || '';
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  const cookie = (req.get('cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`));
  return cookie ? decodeURIComponent(cookie.slice(COOKIE.length + 1)) : null;
}

function createAuth(config = loadConfig()) {
  function issue(user) {
    return jwt.sign({ sub: user.username, role: user.role }, config.secret, { expiresIn: config.expiresIn, issuer: config.issuer, algorithm: 'HS256' });
  }

  function login(req, res) {
    const { username, password } = req.body || {};
    const user = config.users.get(String(username || ''));
    if (!user || !safeEqual(user.password, password || '')) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Sai tên đăng nhập hoặc mật khẩu.' });
    }
    const token = issue(user);
    const { exp } = jwt.decode(token);
    // Only the web UI asks for the cookie (setCookie: true); API clients use the Bearer header.
    if (req.body?.setCookie === true) res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${exp - Math.floor(Date.now() / 1000)}`);
    return res.json({ accessToken: token, tokenType: 'Bearer', expiresAt: new Date(exp * 1000).toISOString(), user: { username: user.username, role: user.role } });
  }

  function logout(_req, res) {
    res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.status(204).send();
  }

  function requireAuth(req, res, next) {
    if (!config.enabled) return next();
    const token = readToken(req);
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Thiếu access token. Hãy đăng nhập qua POST /auth/login.' });
    }
    try {
      const claims = jwt.verify(token, config.secret, { issuer: config.issuer, algorithms: ['HS256'] });
      req.user = { username: claims.sub, role: claims.role };
      req.headers['x-user-id'] = claims.sub;
      req.headers['x-user-role'] = claims.role;
      delete req.headers.authorization; // services do not need the token itself
      return next();
    } catch (error) {
      const expired = error.name === 'TokenExpiredError';
      res.setHeader('WWW-Authenticate', `Bearer error="invalid_token"`);
      return res.status(401).json({
        error: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        message: expired ? 'Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.' : 'Access token không hợp lệ.'
      });
    }
  }

  function me(req, res) {
    requireAuth(req, res, () => res.json({ authenticated: true, user: req.user || null, authEnabled: config.enabled }));
  }

  return { config, issue, login, logout, me, requireAuth };
}

module.exports = { COOKIE, createAuth, loadConfig, parseUsers, readToken };
