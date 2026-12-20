const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const mongoose = require('mongoose');
const env = require('./config/env');
const { pingRedis } = require('./config/redis');
const { ApiResponse, ApiError } = require('./utils/response');
const errorHandler = require('./middleware/errorHandler');

const authRoutes = require('./routes/authRoutes');
const jobRoutes = require('./routes/jobRoutes');
const scheduleRoutes = require('./routes/scheduleRoutes');
const workerRoutes = require('./routes/workerRoutes');
const metricsRoutes = require('./routes/metricsRoutes');

const app = express();

// Trust first proxy (required on Render for accurate client IPs in rate limiting)
app.set('trust proxy', 1);

const normalizeOrigin = (origin) => String(origin || '').trim().replace(/\/+$/, '');

const allowedOrigins = (env.CLIENT_URL || '')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean);

if (env.NODE_ENV !== 'production' && allowedOrigins.length === 0) {
  allowedOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
}

// Security and utility middleware
app.use(helmet());
app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser requests (health checks, curl, server-to-server)
    if (!origin) {
      return callback(null, true);
    }

    const normalized = normalizeOrigin(origin);
    if (allowedOrigins.includes(normalized)) {
      return callback(null, true);
    }

    console.warn(`[CORS] Blocked request from unauthorized origin: ${normalized}`);
    return callback(new ApiError(403, 'Origin not allowed by CORS policy', null, 'CORS_NOT_ALLOWED'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/schedules', scheduleRoutes);
app.use('/api/workers', workerRoutes);
app.use('/api/metrics', metricsRoutes);

// Root Service Info Endpoint
app.get('/', (req, res) => {
  return ApiResponse.success(res, {
    service: 'TaskForge API',
    status: 'RUNNING',
    apiBase: '/api',
    health: '/api/health',
  }, 'TaskForge API is running');
});

// Health Check Endpoint
const healthCheckHandler = async (req, res) => {
  const dbStatus = mongoose.connection.readyState === 1 ? 'UP' : 'DOWN';
  const redisCheck = await pingRedis(2000);
  const workerStatus = req.app.locals.workerStatus || (env.RUN_WORKER_IN_SERVER ? 'PENDING' : 'EXTERNAL_OR_DISABLED');

  const isTest = process.env.NODE_ENV === 'test';
  const isHealthy = isTest || (dbStatus === 'UP' && redisCheck.status === 'UP');
  const httpStatus = isTest || dbStatus === 'UP' ? 200 : 503;

  const payload = {
    status: isHealthy ? 'HEALTHY' : 'DEGRADED',
    service: 'TaskForge API',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: dbStatus,
    redis: redisCheck.status,
    ...(redisCheck.status === 'DOWN' && redisCheck.reason ? { redisReason: redisCheck.reason } : {}),
    worker: workerStatus,
  };

  return ApiResponse.success(
    res,
    payload,
    isHealthy ? 'TaskForge API is operational' : 'TaskForge API is running in degraded mode',
    httpStatus
  );
};

app.get('/api/health', healthCheckHandler);
app.get('/health', healthCheckHandler);

// 404 Handler for undefined routes
app.use((req, res, next) => {
  next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`, null, 'ROUTE_NOT_FOUND'));
});

// Global Error Handler
app.use(errorHandler);

module.exports = app;
