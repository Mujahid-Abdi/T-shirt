# T-shirt Registration System — Milestone 3 continuation

This archive continues the Milestone 2 project. It keeps the existing Express + TypeScript + Firebase Firestore backend and adds admin authentication, protected admin APIs, order review, payment-account and T-shirt management, settings management, a Telegram long-polling bot, and a React admin dashboard.

## Requirements

- Node.js 20 or newer
- A Firebase project with Firestore enabled
- A Telegram bot token from BotFather

## Install and run (Windows PowerShell)

Run these commands from the project root (the folder containing the root `package.json`):

```powershell
npm install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `.env` and set:

- `BOT_TOKEN`: token from BotFather
- `JWT_SECRET`: random secret of at least 32 characters
- `SUPER_ADMIN_USERNAME`: Telegram username, without `@`
- `SUPER_ADMIN_PASSWORD`: initial dashboard password (at least 8 characters)
- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`: preserve the JSON key's `\n` sequences inside the quoted value
- `DASHBOARD_ORIGIN`: frontend origin, default `http://localhost:5173`

Then initialize the first admin and default settings:

```powershell
npm run seed
npm run dev
```

Open a second PowerShell terminal in the same project root and run:

```powershell
npm run dev:dashboard
```

The API runs on `http://localhost:3000`; the admin dashboard runs on `http://localhost:5173`. The bot uses Telegram long polling and starts automatically when `BOT_TOKEN` is configured. Do not run multiple backend instances with the same bot token while using long polling.

## Telegram registration flow

1. `/start` displays active T-shirt designs in configured order, with each design image and a selection button.
2. The user enters full name, Ethiopian phone number, name on shirt, and shirt number.
3. The user chooses campus (Main Campus, Ganda J, Station, Health Campus, or Other), then enters the other campus name if selected.
4. The user chooses size (M, L, XL, XXL).
5. The user selects an active payment account, enters the payer's name, and sends a payment screenshot.
6. The order is saved as `awaiting_confirmation` for admin review.

Commands: `/start`, `/cancel`, `/status`.

Payment screenshots are initially retained as Telegram `file_id` values. Authenticated admins can view them through the API endpoint below; the bot token is never returned to the browser.

## API overview

All admin endpoints require `Authorization: Bearer <token>` from `/api/auth/login`.

### Public

- `GET /health`
- `GET /api/public/config`

### Authentication

- `POST /api/auth/login` — `{ "username": "...", "password": "..." }`
- `GET /api/auth/me`
- `POST /api/auth/admins` — Super Admin only; `{ "username": "...", "password": "...", "role": "admin" }`

### Admin

- `GET /api/admin/dashboard`
- `GET /api/admin/orders?status=awaiting_confirmation&limit=100`
- `GET /api/admin/orders/:id`
- `GET /api/admin/orders/:id/payment-proof`
- `PATCH /api/admin/orders/:id/review` — `{ "action": "confirm" }` or `{ "action": "reject", "reason": "..." }`
- `GET|POST /api/admin/tshirt-types`
- `PATCH|DELETE /api/admin/tshirt-types/:id`
- `GET|POST /api/admin/payment-accounts`
- `PATCH|DELETE /api/admin/payment-accounts/:id`
- `GET|PATCH /api/admin/settings`
- `GET /api/admin/users`

T-shirt creation expects `{ "name", "imageUrl", "price", "active", "order" }`. `price` may be `null` to use the default settings price.

Payment account creation expects `{ "method", "accountNumber", "holderName", "active", "order" }`.

## Important implementation notes

- The dashboard is a React/Vite application in the `dashboard/` workspace. Set `VITE_API_URL` at dashboard build time if the API is not hosted at `http://localhost:3000`.
- The current Telegram implementation uses long polling. `WEBHOOK_URL` is reserved and is not used by this build.
- Firebase Storage configuration is retained from the original project, but this version stores Telegram's screenshot `file_id` as the fallback rather than uploading the image to Storage.
- Firestore may request composite indexes for filtered/orderBy queries. Follow the Firebase error link to create any required index.
- The first admin is created by `npm run seed`. The seed command does not overwrite an existing admin password unless run with `npm run seed -- --reset-password`.
- Protect `.env`; never commit Firebase credentials, bot tokens, or JWT secrets.

## Verification

After installing dependencies, run:

```powershell
npm run typecheck
npm test
npm run build
```

## Render Deployment & Automatic Health Monitoring

### 1. Render Web Service Configuration

- **Build Command**: `npm install && npm run build -w server`
- **Start Command**: `npm run start` (starts `node dist/index.js` from `server/`, listening on `process.env.PORT` and binding `HOST=0.0.0.0`)
- **Health Check Path**: `/healthz` (lightweight HTTP 200 liveness check returning `{ "status": "ok" }`, or `503` during graceful shutdown)
- **Instances**: Run a **single** backend instance when using Telegram long polling (`BOT_TOKEN`) so duplicate polling instances are never started.
- **Required Render Environment Variables** (keep all secrets in Render Environment Variables, never in source code):
  - `NODE_ENV=production`
  - `HOST=0.0.0.0`
  - `BOT_TOKEN`
  - `JWT_SECRET`
  - `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  - `DASHBOARD_ORIGIN` (deployed dashboard URL)
  - `HEALTH_CHECK_TOKEN` (generate a random 32+ char secret for `/api/monitor/heartbeat`; never expose to the dashboard)
  - `BACKEND_PUBLIC_URL` (optional; public Render service URL displayed on the admin Backend Health page)

### 2. GitHub Actions External Heartbeat Scheduler

The workflow [`.github/workflows/humsj-health-check.yml`](.github/workflows/humsj-health-check.yml) runs on a 10-minute cron schedule (`*/10 * * * *`) and supports manual runs (`workflow_dispatch`). It calls `POST /api/monitor/heartbeat` with up to 3 retries (`10s`, `20s`, `30s` delays) and a 20-second request timeout.

Configure these in your GitHub repository (**Settings → Secrets and variables → Actions**):

- **Repository Secret** `HUMSJ_HEALTH_CHECK_TOKEN`: exact same value as `HEALTH_CHECK_TOKEN` in Render.
- **Repository Variable** `HUMSJ_BACKEND_URL`: base URL of your deployed Render backend (for example, `https://humsj-tshirt-api.onrender.com`, without trailing `/api/...`).

### 3. Render Free-Tier Limitations

- Free Render web services sleep after **15 minutes** without inbound traffic.
- The external GitHub Actions heartbeat is intended to provide inbound traffic every **10 minutes**.
- GitHub Actions scheduled workflows are **best-effort** and can be delayed during periods of high platform load.
- A delayed or missed schedule may allow the backend to sleep.
- Render can restart services independently for maintenance or infrastructure events.
- Free Render services are **not recommended for production applications**.
- A 24/7 service consumes approximately **720–744 hours** monthly, which fits within the **750 monthly free instance-hour allowance** only if it is the sole continuously running free instance in the workspace.
- This approach is a **best-effort workaround**, not guaranteed uptime.

