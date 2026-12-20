const Redis = require('ioredis');
const env = require('./env');

const parseRedisUrl = (redisUrl) => {
  try {
    const parsed = new URL(redisUrl.trim());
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
    console.error('[Redis] Failed to parse Redis URL:', err.message);
    return null;
  }
};

const shouldUseTls = (host, port) => {
  if (env.REDIS_TLS) return true;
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

  // Handle REDIS_HOST mistakenly containing a full redis:// or rediss:// URL
  if (typeof env.REDIS_HOST === 'string' && /^(redis|rediss):\/\//i.test(env.REDIS_HOST.trim())) {
    const parsed = parseRedisUrl(env.REDIS_HOST);
    if (parsed) {
      return {
        ...baseOptions,
        ...parsed,
        ...(env.REDIS_PASSWORD && !parsed.password ? { password: env.REDIS_PASSWORD } : {}),
        ...(env.REDIS_USERNAME && !parsed.username ? { username: env.REDIS_USERNAME } : {}),
      };
    }
  }

  const host = (env.REDIS_HOST || '127.0.0.1').trim();
  const port = env.REDIS_PORT || 6379;
  const options = {
    ...baseOptions,
    host,
    port,
    username: env.REDIS_USERNAME || undefined,
    password: env.REDIS_PASSWORD || undefined,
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
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Redis ping timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);

    return { status: 'UP' };
  } catch (err) {
    return { status: 'DOWN', error: lastErrorMessage || err.message };
  } finally {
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
  createRedisClient,
  pingRedis,
};
