# TaskForge Production Deployment Checklist

This checklist reflects the exact environment variables and runtime behavior used by the TaskForge codebase. Never store real secrets, passwords, or API keys in this file or commit `.env` / `.env.production` files to Git.

---

## 1. Frontend Environment Variables (Vercel)

Set these in **Vercel Dashboard → Project → Settings → Environment Variables** (then redeploy — Vite bakes `VITE_*` variables into the bundle at build time):

| Variable | Required | Example Value | Notes |
| --- | --- | --- | --- |
| `VITE_API_URL` | Yes | `https://<your-render-service>.onrender.com/api` | Must use the `VITE_` prefix and end with `/api`. Do **not** use `API_URL` (Vite ignores it). |

### Vercel Project Settings

- **Root Directory**: `client`
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **SPA Routing**: Configured via [`client/vercel.json`](./client/vercel.json) (`/(.*) -> /index.html`) so refreshing `/login`, `/dashboard`, or `/jobs/:id` does not return 404.

---

## 2. Backend Environment Variables (Render)

Set these in **Render Dashboard → Service → Environment**:

### Required Core Variables

| Variable | Required | Example Value | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `production` | Enables production safety checks (no stack traces, requires explicit `MONGODB_URI`, strict CORS). |
| `PORT` | Auto / Yes | `10000` (Render default) | Render injects `PORT`; Express binds to `0.0.0.0:${PORT}`. |
| `CLIENT_URL` | Yes | `https://<your-app>.vercel.app` | Exact Vercel frontend origin (no trailing slash). Supports comma-separated origins for multiple frontends/preview domains. |
| `MONGODB_URI` | Yes | `mongodb+srv://<user>:<url-encoded-pass>@<cluster>.mongodb.net/TaskForge?retryWrites=true&w=majority` | Must start with `mongodb://` or `mongodb+srv://`. URL-encode special characters in username/password. Match exact database name casing (`TaskForge`). |
| `JWT_SECRET` | Yes | `<random 32+ char string>` | Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. |
| `JWT_REFRESH_SECRET` | Yes | `<different random 32+ char string>` | Must differ from `JWT_SECRET`. |
| `JWT_EXPIRES_IN` | Optional | `15m` | Short-lived access token lifetime. |
| `JWT_REFRESH_EXPIRES_IN` | Optional | `7d` | Refresh token lifetime. |

### Redis & BullMQ Variables

Use **either** `REDIS_URL` (recommended for Render Redis / Upstash / Redis Cloud) **or** the individual host/port variables:

| Variable | Required | Example Value | Notes |
| --- | --- | --- | --- |
| `REDIS_URL` | Recommended | `rediss://default:<password>@<host>:<port>` | `rediss://` automatically enables TLS. Overrides `REDIS_HOST`/`REDIS_PORT`. |
| `REDIS_HOST` | If no `REDIS_URL` | `<redis-hostname>` | Do **not** leave as `127.0.0.1` in production. |
| `REDIS_PORT` | If no `REDIS_URL` | `6379` (or `6380` TLS) | Defaults to `6379` if omitted. |
| `REDIS_USERNAME` | Optional | `default` | Needed by some Redis 6+ ACL providers. |
| `REDIS_PASSWORD` | If auth enabled | `<redis-password>` | Required for managed Redis instances. |
| `REDIS_TLS` | Optional | `true` | Automatically enabled for `rediss://`, port `6380`, and `*.upstash.io`. |

### Worker, Scheduler & Email Variables

| Variable | Required | Example Value | Notes |
| --- | --- | --- | --- |
| `RUN_WORKER_IN_SERVER` | Single-service only | `true` | Set `true` if you do **not** run a separate Render Background Worker (`npm run worker`). |
| `RUN_SCHEDULER_IN_SERVER` | Single-service only | `true` | Set `true` if you do **not** run a separate scheduler service (`npm run scheduler`). |
| `WORKER_CONCURRENCY` | Optional | `5` | Concurrent jobs processed per worker. |
| `LOCK_DURATION` | Optional | `30000` | BullMQ job lock window in ms. |
| `RESEND_API_KEY` | For real emails | `re_<your-key>` | Without a valid key (or with placeholder), `send_email` runs in mock mode. |
| `EMAIL_FROM` | Optional | `TaskForge <onboarding@resend.dev>` | Verified sender address in Resend. |

---

## 3. MongoDB Atlas Configuration

1. **Cluster Status**: Confirm `Cluster0` is **Active** (not **Paused**). Free-tier M0 clusters auto-pause after prolonged inactivity, which removes their DNS SRV records and causes `querySrv ENOTFOUND`.
   - If paused, click **Resume** in Atlas and wait until the cluster shows active (usually 1–3 minutes).
   - If the cluster was deleted/recreated, copy the **new** SRV connection string from **Connect → Drivers → Node.js** and update `MONGODB_URI` in Render.
2. **Database Name Casing**: Keep the database name casing consistent with the existing database (`TaskForge`) to avoid `db already exists with different case` errors.
3. **Database User**: Confirm the user in `MONGODB_URI` exists under **Database Access** with read/write privileges on `TaskForge`, and URL-encode any special characters (`@`, `:`, `/`, `#`, `%`, `?`, `&`) in the password.
4. **Network Access**: Under **Network Access**, allow Render's outbound IPs (or `0.0.0.0/0` temporarily while verifying on dynamic free-tier Render egress).

---

## 4. Redis Configuration

1. Provision a managed Redis instance (Render Key Value / Redis, Upstash Redis, or Redis Cloud).
2. Ensure the service is **Running** and copy the connection string (`rediss://...` or `redis://...`).
3. Set `REDIS_URL` in Render (preferred) — or set `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, and `REDIS_TLS=true` if TLS is required.
4. Never use `red-placeholder-id` or `127.0.0.1` in production.

---

## 5. Render Service Configuration

- **Root Directory**: `server`
- **Build Command**: `npm install` (or `npm ci --omit=dev`)
- **Start Command**: `npm start`
- **Health Check Path**: `/api/health`
- **Single-service vs multi-service**:
  - **Free tier (single web service)**: Set `RUN_WORKER_IN_SERVER=true` and `RUN_SCHEDULER_IN_SERVER=true`.
  - **Production (multi-service)**: Leave both `false` on the API service, and deploy separate services running `npm run worker` and `npm run scheduler` with the same `MONGODB_URI` and Redis env vars.

---

## 6. Deployment & Restart Order

1. Confirm MongoDB Atlas cluster is **Active** and credentials work.
2. Confirm managed Redis service is **Running**.
3. Update all required environment variables in **Render** (including `CLIENT_URL`, `MONGODB_URI`, `REDIS_URL` or host/port/password, `JWT_SECRET`, `JWT_REFRESH_SECRET`, and worker/scheduler flags).
4. Trigger **Manual Deploy → Clear build cache & deploy** (or push to `main`) on Render.
5. Check Render logs for:
   - `[MongoDB] Connected: <host>/TaskForge`
   - `[Redis] Startup connectivity check: UP`
   - `TaskForge API Server running on port <PORT>`
6. Set `VITE_API_URL` in **Vercel** to `https://<your-render-service>.onrender.com/api` and trigger a **Redeploy** (required so Vite rebuilds with the env var).

---

## 7. Production Health-Check & Verification Endpoints

| Check | Endpoint | Expected Response |
| --- | --- | --- |
| API + DB + Redis Health | `GET https://<render-url>/api/health` | HTTP `200`, `success: true`, `database: "UP"`, `redis: "UP"` |
| Auth Registration | `POST /api/auth/register` | HTTP `201` with `user` and `tokens` (`accessToken`, `refreshToken`) |
| Auth Login | `POST /api/auth/login` | HTTP `200` with `user` and `tokens` |
| Current User | `GET /api/auth/me` (Bearer token) | HTTP `200` with `user` |
| Token Refresh | `POST /api/auth/refresh` (`{ refreshToken }`) | HTTP `200` with new `tokens` |
| CORS Preflight | `OPTIONS /api/auth/login` with `Origin: https://<vercel-app>` | Response includes `Access-Control-Allow-Origin: https://<vercel-app>` |
| Job Lifecycle | `POST /api/jobs` → `GET /api/jobs/:id` | Transitions `PENDING` → `QUEUED` → `PROCESSING` → `SUCCESS` |

---

## 8. Secret Rotation Reminder

If any `.env` credentials, MongoDB passwords, Redis passwords, JWT secrets, or Resend API keys were ever shared or committed to Git history, rotate them immediately in MongoDB Atlas, your Redis provider, Resend, and Render.
