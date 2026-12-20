import axios from 'axios';

const resolveBaseUrl = () => {
  const configured = import.meta.env.VITE_API_URL;
  if (configured && configured.trim()) {
    return configured.trim().replace(/\/+$/, '');
  }

  if (import.meta.env.DEV) {
    return 'http://localhost:5000/api';
  }

  console.warn('[TaskForge] VITE_API_URL is not set; falling back to default Render backend URL.');
  return 'https://taskforge-ux4l.onrender.com/api';
};

const baseURL = resolveBaseUrl();
const REQUEST_TIMEOUT_MS = 30000;

const api = axios.create({
  baseURL,
  timeout: REQUEST_TIMEOUT_MS,
  headers: {
    'Content-Type': 'application/json',
  },
});

let refreshPromise = null;

const clearAuthStorage = () => {
  localStorage.removeItem('taskforge_token');
  localStorage.removeItem('taskforge_refresh_token');
  localStorage.removeItem('taskforge_user');
};

const redirectToLogin = () => {
  if (window.location.pathname !== '/login' && window.location.pathname !== '/register') {
    window.location.href = '/login';
  }
};

const formatApiError = async (error) => {
  if (error.code === 'ECONNABORTED' || /timeout/i.test(error.message || '')) {
    return new Error('Request timed out. The server may be starting up or temporarily unreachable. Please try again.');
  }

  if (!error.response) {
    return new Error('Unable to reach the backend server. Please verify the API is online and CORS is configured correctly.');
  }

  let responseData = error.response?.data;
  if (typeof Blob !== 'undefined' && responseData instanceof Blob) {
    try {
      const text = await responseData.text();
      responseData = JSON.parse(text);
    } catch {
      responseData = null;
    }
  }

  const message =
    responseData?.error?.message ||
    responseData?.message ||
    error.message ||
    'An error occurred';

  return new Error(message);
};

// Request interceptor to add Bearer JWT token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('taskforge_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor with single-flight JWT refresh token flow
api.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    const originalRequest = error.config || {};
    const status = error.response?.status;
    const requestUrl = String(originalRequest.url || '');
    const isAuthAttempt =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/register') ||
      requestUrl.includes('/auth/refresh');

    if (status === 401 && !isAuthAttempt && !originalRequest._retry) {
      const storedRefreshToken = localStorage.getItem('taskforge_refresh_token');
      if (storedRefreshToken) {
        originalRequest._retry = true;
        try {
          if (!refreshPromise) {
            refreshPromise = axios
              .post(
                `${baseURL}/auth/refresh`,
                { refreshToken: storedRefreshToken },
                { timeout: REQUEST_TIMEOUT_MS }
              )
              .then((res) => {
                const tokens = res.data?.data?.tokens;
                if (!tokens?.accessToken) {
                  throw new Error('Refresh response did not include an access token');
                }
                localStorage.setItem('taskforge_token', tokens.accessToken);
                if (tokens.refreshToken) {
                  localStorage.setItem('taskforge_refresh_token', tokens.refreshToken);
                }
                return tokens.accessToken;
              })
              .finally(() => {
                refreshPromise = null;
              });
          }

          const newAccessToken = await refreshPromise;
          originalRequest.headers = originalRequest.headers || {};
          originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
          return api(originalRequest);
        } catch {
          clearAuthStorage();
          redirectToLogin();
          return Promise.reject(new Error('Your session has expired. Please sign in again.'));
        }
      }

      clearAuthStorage();
      redirectToLogin();
    } else if (status === 401 && !isAuthAttempt) {
      clearAuthStorage();
      redirectToLogin();
    }

    return Promise.reject(await formatApiError(error));
  }
);

export default api;
