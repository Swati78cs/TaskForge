const Redis = require('ioredis');
const env = require('./env');

const stripQuotes = (value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
};

const sanitizeRedisMessage = (message = '') => {
  return String(message)
    .replace(/(rediss?:\/\/)[^@\s]+@/gi, '$1***:***@')
    .replace(/(password[=:\s]+)[^\s,;]+/gi, '$1***');
};

const classifyRedisError = (errorMessage = '') => {
  const msg = String(errorMessage || '').toUpperCase();
  if (msg.includes('ENOTFOUND') || msg.includes('EAI_AGAIN')) return 'ENOTFOUND';
  if (msg.includes('ECONNREFUSED')) return 'ECONNREFUSED';
  if (
    msg.includes('WRONGPASS') ||
    msg.includes('NOAUTH') ||
    msg.includes('INVALID PASSWORD') ||
    msg.includes('AUTHENTICATION') ||
    msg.includes('ERR AUTH')
  ) {
    return 'AUTH_FAILED';
  }
  if (msg.includes('ETIMEDOUT') || msg.includes('TIMED OUT') || msg.includes('TIMEOUT')) {
    return 'TIMEOUT';
  }
  if (
    msg.includes('CERT') ||
    msg.includes('TLS') ||
    msg.includes('SSL') ||
    msg.includes('WRONG_VERSION_NUMBER') ||
    msg.includes('SELF_SIGNED') ||
    msg.includes('UNABLE_TO_VERIFY')
  ) {
    return 'TLS_ERROR';
  }
  if (msg.includes('ECONNRESET') || msg.includes('CONNECTION IS CLOSED') || msg.includes('READONLY')) {
    return 'CONNECTION_RESET';
  }
  return 'CONNECTION_ERROR';
};

const parseRedisUrl = (redisUrl) => {
  try {
    const cleaned = stripQuotes(redisUrl);
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      throw new Error(`Unsupported protocol "${parsed.protocol}"`);
    }
    const isTls = parsed.protocol === 'rediss:';
    const options = {
      host: parsed.hostname,
      port: parseInt(parsed.port || (isTls ? '6380' : '6379'), 10),
    };
    if (parsed.username) {
      options.username = decodeURIComponent(parsed.username);
    }
    if (parsed.password) {
      options.password = decodeURIComponent(parsed.password);
    }
    if (isTls) {
      options.tls = {
        rejectUnauthorized: true,
      };
    }
    return options;
  } catch (err) {
    console.error('[Redis] Failed to parse Redis URL:', sanitizeRedisMessage(err.message));
    return null;
  }
};

const shouldUseTls = (host, port) => {
  if (env.REDIS_TLS === true) return true;
  if (env.REDIS_TLS === false) return false;
  if (typeof host === 'string' && host.endsWith('.upstash.io')) return true;
  if (port === 6380) return true;
  return false;
};

const getRedisConnectionOptions = () => {
  const baseOptions = {
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: false,
    skipVersionCheck: true,
    retryStrategy: (times) => {
      // Exponential backoff capped at 5s for transient Redis reconnection attempts
      const delay = Math.min(times * 500, 5000);
      return delay;
    },
  };

  if (env.REDIS_URL) {
    const parsed = parseRedisUrl(env.REDIS_URL);
    if (parsed) {
      return {
        ...baseOptions,
        ...parsed,
      };
    }
  }

  const rawHost = stripQuotes(env.REDIS_HOST || '127.0.0.1');

  // Handle REDIS_HOST mistakenly containing a full redis:// or rediss:// URL
  if (typeof rawHost === 'string' && /^(redis|rediss):\/\//i.test(rawHost)) {
    const parsed = parseRedisUrl(rawHost);
    if (parsed) {
      return {
        ...baseOptions,
        ...parsed,
        ...(env.REDIS_PASSWORD && !parsed.password ? { password: stripQuotes(env.REDIS_PASSWORD) } : {}),
        ...(env.REDIS_USERNAME && !parsed.username ? { username: stripQuotes(env.REDIS_USERNAME) } : {}),
      };
    }
  }

  let host = rawHost || '127.0.0.1';
  let port = env.REDIS_PORT || 6379;

  // Handle host:port format placed in REDIS_HOST without a scheme
  const hostPortMatch = host.match(/^([^:\[\]]+):(\d+)$/);
  if (hostPortMatch) {
    host = hostPortMatch[1];
    port = parseInt(hostPortMatch[2], 10);
  }

  const options = {
    ...baseOptions,
    host,
    port,
    username: env.REDIS_USERNAME ? stripQuotes(env.REDIS_USERNAME) : undefined,
    password: env.REDIS_PASSWORD ? stripQuotes(env.REDIS_PASSWORD) : undefined,
  };

  if (shouldUseTls(host, port)) {
    options.tls = {
      rejectUnauthorized: true,
    };
  }

  return options;
};

const getSafeRedisSummary = () => {
  const opts = getRedisConnectionOptions();
  return {
    host: opts.host,
    port: opts.port,
    tls: Boolean(opts.tls),
    auth: Boolean(opts.password),
  };
};

const createRedisClient = () => {
  const client = new Redis(getRedisConnectionOptions());
  let lastErrorLogAt = 0;
  client.on('error', (err) => {
    if (process.env.NODE_ENV !== 'test') {
      const now = Date.now();
      if (now - lastErrorLogAt > 10000) {
        lastErrorLogAt = now;
        console.error('[Redis] Connection Error:', err.message);
      }
    }
  });
  client.on('connect', () => {
    if (process.env.NODE_ENV !== 'test') {
      console.log('[Redis] Connected successfully');
    }
  });
  return client;
};

const pingRedis = async (timeoutMs = 3000) => {
  if (process.env.NODE_ENV === 'test') {
    return { status: 'SKIPPED' };
  }

  let client;
  let timer;
  let lastErrorMessage = '';
  try {
    const opts = {
      ...getRedisConnectionOptions(),
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
      lazyConnect: true,
      connectTimeout: timeoutMs,
    };
    client = new Redis(opts);
    client.on('error', (err) => {
      if (err?.message) {
        lastErrorMessage = err.message;
      }
    });

    await Promise.race([
      (async () => {
        await client.connect();
        await client.ping();
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis ping timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);

    return { status: 'UP' };
  } catch (err) {
    const rawError = lastErrorMessage || err.message;
    const safeError = sanitizeRedisMessage(rawError);
    return {
      status: 'DOWN',
      reason: classifyRedisError(rawError),
      error: safeError,
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (client) {
      try {
        client.disconnect();
      } catch {
        // Ignore disconnect errors during health probe
      }
    }
  }
};

module.exports = {
  getRedisConnectionOptions,
  getSafeRedisSummary,
  classifyRedisError,
  sanitizeRedisMessage,
  createRedisClient,
  pingRedis,
};
