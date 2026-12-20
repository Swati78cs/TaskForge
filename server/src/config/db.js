const mongoose = require('mongoose');
const env = require('./env');

const sanitizeMongoMessage = (message = '') => {
  return String(message).replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1***:***@');
};

const getSafeMongoTarget = (uri) => {
  try {
    const parsed = new URL(uri);
    return `${parsed.protocol}//${parsed.hostname}${parsed.pathname || ''}`;
  } catch {
    return 'invalid-uri';
  }
};

const validateMongoUri = (uri) => {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw new Error('MONGODB_URI is missing or empty. Set a valid mongodb:// or mongodb+srv:// connection string.');
  }

  const trimmed = uri.trim();
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    throw new Error('Invalid MONGODB_URI scheme. Expected connection string to start with "mongodb://" or "mongodb+srv://".');
  }

  return trimmed;
};

const classifyMongoError = (error) => {
  const msg = String(error?.message || '');
  if (msg.includes('querySrv ENOTFOUND') || error?.code === 'ENOTFOUND') {
    return 'DNS SRV lookup failed (ENOTFOUND). Check whether the MongoDB Atlas cluster is PAUSED, deleted, or the hostname in MONGODB_URI is incorrect.';
  }
  if (msg.includes('querySrv ECONNREFUSED')) {
    return 'DNS SRV lookup refused (ECONNREFUSED). The DNS resolver blocked or refused the SRV query.';
  }
  if (msg.includes('ECONNREFUSED')) {
    return 'Connection refused (ECONNREFUSED). Verify the MongoDB server is running and reachable on the configured host/port.';
  }
  if (msg.toLowerCase().includes('authentication failed') || error?.code === 18) {
    return 'MongoDB authentication failed. Verify username, URL-encoded password, and database user permissions.';
  }
  if (msg.toLowerCase().includes('server selection timed out') || msg.includes('ETIMEDOUT')) {
    return 'MongoDB server selection timed out. Check Atlas cluster status, network access (IP allowlist), and firewall rules.';
  }
  return null;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const connectDB = async (uriOverride = null, options = {}) => {
  const rawUri = uriOverride !== null ? uriOverride : env.MONGODB_URI;
  const uri = validateMongoUri(rawUri);
  const maxRetries = options.maxRetries ?? 1;
  const retryDelayMs = options.retryDelayMs ?? 3000;
  const serverSelectionTimeoutMS = options.serverSelectionTimeoutMS ?? 10000;

  let lastError;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const conn = await mongoose.connect(uri, {
        serverSelectionTimeoutMS,
      });
      console.log(`[MongoDB] Connected: ${conn.connection.host}/${conn.connection.name}`);
      return conn;
    } catch (error) {
      lastError = error;
      const safeMsg = sanitizeMongoMessage(error.message);
      const hint = classifyMongoError(error);
      console.error(`[MongoDB] Connection Error (attempt ${attempt}/${maxRetries}, target=${getSafeMongoTarget(uri)}): ${safeMsg}`);
      if (hint) {
        console.error(`[MongoDB] Diagnosis: ${hint}`);
      }
      if (attempt < maxRetries) {
        console.log(`[MongoDB] Retrying connection in ${retryDelayMs}ms...`);
        await sleep(retryDelayMs);
      }
    }
  }

  throw lastError;
};

const disconnectDB = async () => {
  try {
    await mongoose.disconnect();
    console.log('[MongoDB] Disconnected successfully');
  } catch (error) {
    console.error(`[MongoDB] Disconnect Error: ${sanitizeMongoMessage(error.message)}`);
  }
};

module.exports = {
  connectDB,
  disconnectDB,
  validateMongoUri,
  sanitizeMongoMessage,
  getSafeMongoTarget,
  classifyMongoError,
};
