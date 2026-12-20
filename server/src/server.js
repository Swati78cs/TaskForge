const app = require('./app');
const env = require('./config/env');
const { connectDB, disconnectDB, getSafeMongoTarget, sanitizeMongoMessage } = require('./config/db');
const { getSafeRedisSummary, pingRedis } = require('./config/redis');
const { closeJobQueue } = require('./queues/jobQueue');

const DEFAULT_JWT_SECRET = 'taskforge_default_secret_key_32_chars_min';
const DEFAULT_JWT_REFRESH_SECRET = 'taskforge_default_refresh_secret_key_32_chars_min';

const logStartupWarnings = () => {
  if (env.NODE_ENV !== 'production') return;

  if (!env.CLIENT_URL) {
    console.warn('[Config Warning] CLIENT_URL is not set in production. Browser requests from Vercel will be blocked by CORS.');
  }
  if (env.JWT_SECRET === DEFAULT_JWT_SECRET || env.JWT_REFRESH_SECRET === DEFAULT_JWT_REFRESH_SECRET) {
    console.warn('[Security Warning] Default fallback JWT secret(s) are in use in production. Set strong JWT_SECRET and JWT_REFRESH_SECRET.');
  }
  if (!env.REDIS_URL && env.REDIS_HOST === '127.0.0.1') {
    console.warn('[Config Warning] Redis is pointing to 127.0.0.1 in production. Set REDIS_URL or managed REDIS_HOST/REDIS_PORT/REDIS_PASSWORD.');
  }
  if (!env.RUN_WORKER_IN_SERVER) {
    console.log('[Config Info] RUN_WORKER_IN_SERVER is false. Ensure a separate worker service (npm run worker) is running.');
  }
  if (!env.RUN_SCHEDULER_IN_SERVER) {
    console.log('[Config Info] RUN_SCHEDULER_IN_SERVER is false. Ensure a separate scheduler service (npm run scheduler) is running.');
  }
};

const startServer = async () => {
  try {
    const redisSummary = getSafeRedisSummary();
    console.log('================================================');
    console.log(`Starting TaskForge API Server (${env.NODE_ENV})`);
    console.log(`Port: ${env.PORT} | Mongo Target: ${getSafeMongoTarget(env.MONGODB_URI)}`);
    console.log(`Redis Target: ${redisSummary.host}:${redisSummary.port} (tls=${redisSummary.tls}, auth=${redisSummary.auth})`);
    console.log(`CORS Origins: ${env.CLIENT_URL || '(none configured)'}`);
    console.log('================================================');

    logStartupWarnings();

    await connectDB(null, {
      maxRetries: env.NODE_ENV === 'production' ? 3 : 1,
      retryDelayMs: 3000,
    });

    const redisCheck = await pingRedis(5000);
    if (redisCheck.status === 'UP') {
      console.log('[Redis] Startup connectivity check: UP');
    } else {
      console.warn(`[Redis] Startup connectivity check: ${redisCheck.status}${redisCheck.error ? ` (${redisCheck.error})` : ''}`);
    }

    const server = app.listen(env.PORT, '0.0.0.0', () => {
      console.log(`================================================`);
      console.log(`🚀 TaskForge API Server running on port ${env.PORT}`);
      console.log(`🌍 Environment: ${env.NODE_ENV}`);
      console.log(`================================================`);
    });

    let workerInstance = null;
    let workerRetryTimer = null;
    app.locals.workerStatus = env.RUN_WORKER_IN_SERVER ? 'WAITING_FOR_REDIS' : 'EXTERNAL_OR_DISABLED';

    const startInProcessWorker = () => {
      if (workerInstance) return;
      const { createWorker } = require('./workers/jobWorker');
      workerInstance = createWorker();
      app.locals.workerStatus = 'ACTIVE';
      console.log(`[Server] In-process worker active [ID: ${workerInstance.workerId}]`);
    };

    if (env.RUN_WORKER_IN_SERVER) {
      if (redisCheck.status === 'UP') {
        startInProcessWorker();
      } else {
        console.warn('[Server] Skipping in-process worker startup because Redis is currently unavailable. Will retry every 30s.');
        workerRetryTimer = setInterval(async () => {
          if (workerInstance) {
            clearInterval(workerRetryTimer);
            workerRetryTimer = null;
            return;
          }
          const retryCheck = await pingRedis(3000);
          if (retryCheck.status === 'UP') {
            console.log('[Redis] Connectivity restored. Starting in-process worker...');
            clearInterval(workerRetryTimer);
            workerRetryTimer = null;
            startInProcessWorker();
          }
        }, 30000);
        if (typeof workerRetryTimer.unref === 'function') {
          workerRetryTimer.unref();
        }
      }
    }

    if (env.RUN_SCHEDULER_IN_SERVER) {
      const { startSchedulerEngine } = require('./scheduler/schedulerEngine');
      startSchedulerEngine();
      console.log(`[Server] In-process scheduler active`);
    }

    const gracefulShutdown = async (signal) => {
      console.log(`\n[Server] ${signal} signal received. Closing HTTP server...`);
      if (workerRetryTimer) {
        clearInterval(workerRetryTimer);
        workerRetryTimer = null;
      }
      if (workerInstance) {
        try {
          await workerInstance.stop();
          app.locals.workerStatus = 'STOPPED';
        } catch (e) {
          console.error('[Server] Error stopping worker:', e.message);
        }
      }
      if (env.RUN_SCHEDULER_IN_SERVER) {
        try {
          const { stopSchedulerEngine } = require('./scheduler/schedulerEngine');
          stopSchedulerEngine();
        } catch (e) {
          console.error('[Server] Error stopping scheduler:', e.message);
        }
      }
      await closeJobQueue();
      server.close(async () => {
        await disconnectDB();
        console.log('[Server] HTTP server closed.');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  } catch (error) {
    console.error('[Server] Failed to start:', sanitizeMongoMessage(error.message || error));
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

module.exports = startServer;
