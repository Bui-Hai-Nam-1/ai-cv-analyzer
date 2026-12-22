// Inter-service HTTP client: timeout + retry with backoff + circuit breaker.
// Business errors (4xx) are passed through unchanged and never retried;
// infrastructure errors are reported as 503 (unavailable) or 504 (timeout).

class CircuitOpenError extends Error {
  constructor(name) {
    super(`CIRCUIT_OPEN:${name}`);
    this.code = 'CIRCUIT_OPEN';
    this.status = 503;
  }
}

class CircuitBreaker {
  constructor({ name, failureThreshold = 3, resetTimeoutMs = 10000, now = () => Date.now() } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.now = now;
    this.state = 'CLOSED';
    this.failures = 0;
    this.openedAt = 0;
  }

  // Returns true if a call may go through. In HALF_OPEN only one trial call is allowed.
  allowRequest() {
    if (this.state === 'OPEN') {
      if (this.now() - this.openedAt < this.resetTimeoutMs) return false;
      this.state = 'HALF_OPEN';
      this.trialInFlight = false;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.trialInFlight) return false;
      this.trialInFlight = true;
    }
    return true;
  }

  onSuccess() {
    this.state = 'CLOSED';
    this.failures = 0;
    this.trialInFlight = false;
  }

  onFailure() {
    this.trialInFlight = false;
    this.failures += 1;
    if (this.state === 'HALF_OPEN' || this.failures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = this.now();
    }
  }

  snapshot() {
    return { name: this.name, state: this.state, failures: this.failures };
  }
}

function createHttpClient({
  timeoutMs = 2500,
  retries = 1,
  backoffMs = 150,
  fetchImpl = (...args) => fetch(...args),
  breakerOptions = {},
  breakerNames = []
} = {}) {
  const breakers = new Map();
  const breakerFor = name => {
    if (!breakers.has(name)) breakers.set(name, new CircuitBreaker({ name, ...breakerOptions }));
    return breakers.get(name);
  };
  breakerNames.forEach(breakerFor); // known dependencies show as CLOSED from the start

  async function getJson(url, { breaker: breakerName = new URL(url).host } = {}) {
    const breaker = breakerFor(breakerName);
    if (!breaker.allowRequest()) throw new CircuitOpenError(breakerName);

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      // timeoutMs <= 0 disables the timeout (used only for the "before" fault experiment).
      const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const response = await fetchImpl(url, { signal: controller.signal });
        if (response.status >= 400 && response.status < 500) {
          // The dependency answered: it is healthy, the request is wrong. Do not retry.
          breaker.onSuccess();
          const body = await response.json().catch(() => null);
          const error = new Error(`UPSTREAM_BUSINESS_${response.status}`);
          error.status = response.status;
          error.upstreamError = body?.error || null;
          throw error;
        }
        if (!response.ok) throw new Error(`UPSTREAM_HTTP_${response.status}`);
        const data = await response.json();
        breaker.onSuccess();
        return data;
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        lastError = error;
        if (attempt < retries) await new Promise(resolve => setTimeout(resolve, backoffMs * (attempt + 1)));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    breaker.onFailure();
    const timedOut = lastError?.name === 'AbortError';
    const error = new Error(timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', { cause: lastError });
    error.status = timedOut ? 504 : 503;
    throw error;
  }

  return {
    getJson,
    breakers: () => [...breakers.values()].map(item => item.snapshot())
  };
}

module.exports = { CircuitBreaker, CircuitOpenError, createHttpClient };
