# SyncHub Backend API

Production-oriented REST and real-time API for **SyncHub**, a collaborative task management platform built with Node.js, Express 5, MongoDB (Mongoose), Socket.IO, and Nodemailer.

---

## Tech Stack

- **Runtime & Framework:** Node.js, Express 5
- **Database:** MongoDB with Mongoose 9
- **Authentication:** JWT (`HttpOnly` cookies + `Authorization: Bearer` support), Google OAuth (`google-auth-library`), `bcrypt` (cost factor `12`)
- **Real-time:** Socket.IO (JWT-authenticated handshake)
- **Email & Scheduling:** Nodemailer (SMTP), `node-cron` (daily task reminders at 12:00 AM PKT)
- **Security:** `helmet`, strict CORS allowlist, `express-rate-limit` v8 (IPv6-safe), `passwordChangedAt` + `tokenVersion` session invalidation, SHA-256 single-use password reset tokens

---

## Project Structure

```text
src/
├── config/
│   └── db.js                   # MongoDB connection
├── controllers/
│   ├── auth.controller.js      # Signup, signin, Google OAuth, logout, change/forgot/reset password
│   ├── task.controller.js      # Personal task CRUD
│   ├── friend.controller.js    # Friend requests & friendships
│   └── shared.task.controller.js
├── middlewares/
│   ├── auth.middleware.js      # JWT verification + passwordChangedAt/tokenVersion checks
│   └── error.middleware.js     # Centralized error handler & asyncHandler
├── models/
│   ├── user.model.js
│   ├── task.model.js
│   ├── friend.request.model.js
│   └── shared.task.model.js
├── routes/
│   ├── auth.route.js
│   ├── task.route.js
│   ├── friend.route.js
│   └── shared.task.routes.js
├── services/
│   └── task.scheduler.js       # Cron job for due-tomorrow & overdue reminders
├── socket/
│   ├── index.js
│   ├── socket.auth.js          # Socket.IO handshake JWT auth
│   ├── socket.handlers.js
│   └── socket.instance.js
├── utils/
│   └── email.util.js           # HTML/text email templates & Nodemailer helpers
└── server.js                   # App bootstrap, Helmet, CORS, routes, HTTP + Socket.IO server
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- MongoDB Atlas cluster or local MongoDB instance
- SMTP credentials (e.g., Gmail App Password) for emails
- Google Cloud OAuth Client ID (for Google Sign-In)

### Installation

```bash
git clone <your-backend-repo-url>
cd SyncHub-Backend
npm install
cp .env.example .env
```

Fill in `.env` using the template in [`.env.example`](.env.example):

| Variable | Description |
|---|---|
| `PORT` | Server port (default: `5000`) |
| `NODE_ENV` | `development` or `production` |
| `MONGODB_URI` | MongoDB connection string |
| `CLIENT_ORIGINS` | Comma-separated allowed browser origins (no trailing slashes) |
| `FRONTEND_URL` | Base URL used in password reset email links (no trailing slash) |
| `JWT_SECRET` | Long random secret (`node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`) |
| `JWT_EXPIRES_IN` | JWT expiry duration (e.g., `7d`) |
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID (must match frontend) |
| `SMTP_HOST` / `SMTP_PORT` | SMTP server host and port (e.g., `smtp.gmail.com` / `587`) |
| `SMTP_USER` / `SMTP_PASS` | SMTP username and App Password |

### Running Locally

```bash
# Development (with nodemon)
npm run dev

# Production
npm start
```

Health check: `GET /` returns `200 OK` with `{ "success": true, "message": "SyncHub Backend API is running" }`.

---

## API Reference

All private routes accept authentication via either the `HttpOnly` `token` cookie (used by the web app) or `Authorization: Bearer <token>` (Postman/mobile clients).

### Auth (`/api/auth`)

| Method | Endpoint | Auth | Rate Limit | Description |
|---|---|---|---|---|
| `POST` | `/signup` | Public | 5 / 15m (IP) | Register a new local account |
| `POST` | `/login` / `/signin` | Public | 10 / 15m (IP) | Authenticate with email & password |
| `POST` | `/google` | Public | 10 / 15m (IP) | Sign in / link account via Google ID token |
| `POST` | `/logout` / `/signout` | Public | — | Clear auth cookie |
| `POST` | `/forgot-password` | Public | 5 / 15m (IP) | Send single-use 15-min reset link (anti-enumeration) |
| `POST` | `/reset-password/:token` | Public | 10 / 15m (IP) | Verify SHA-256 token, update password, invalidate old JWTs |
| `PATCH` | `/change-password` | Required | 5 / 15m (User) | Update password (`403` on wrong current password, re-issues fresh cookie) |
| `GET` | `/:id` | Required | — | Get user profile (`email` returned only for self) |

### Tasks (`/api/tasks`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/create` | Required | Create a task owned by `req.user._id` |
| `GET` | `/` | Required | List authenticated user's tasks |
| `GET` | `/:id` | Required | Get a single task |
| `PATCH` | `/:id` | Required | Update a task |
| `DELETE` | `/:id` | Required | Delete a task |

### Friends (`/api/friends`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/request` | Required | Send a friend request by recipient email |
| `GET` | `/received` | Required | List pending received requests |
| `GET` | `/sent` | Required | List pending sent requests |
| `PATCH` | `/:requestId/accept` | Required | Accept a pending friend request |
| `PATCH` | `/:requestId/reject` | Required | Reject a pending friend request |
| `GET` | `/` | Required | List accepted friends |
| `DELETE` | `/requests/:requestId` | Required | Cancel a pending sent request |
| `DELETE` | `/:friendId` | Required | Remove an accepted friend (by User `_id`) |

### Shared Tasks (`/api/shared-tasks`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/` | Required | Share a task with a friend |
| `GET` | `/` | Required | List shared tasks |
| `PATCH` | `/:id/status` | Required | Update shared task status |
| `DELETE` | `/:id` | Required | Remove a shared task |

---

## Security Design

- **Password Policy:** 8–72 UTF-8 bytes (`Buffer.byteLength`) to prevent bcrypt silent truncation and DoS, plus uppercase, lowercase, and numeric complexity checks. Hashed with `bcrypt` cost factor `12`.
- **Session Invalidation:** Every password change or reset updates `passwordChangedAt` and increments `tokenVersion`. Both HTTP middleware and Socket.IO handshake auth reject older JWTs with `401`.
- **Interceptor-Safe Status Codes:** Wrong `currentPassword` on `PATCH /api/auth/change-password` returns `403 Forbidden` (not `401`) so frontend auto-logout interceptors do not trigger.
- **Anti-Enumeration:** `forgot-password` always returns a generic `200 OK`, and `signIn` performs a dummy `bcrypt.compare` on missing/non-local users to equalize timing.
- **Reset Token Hygiene:** Raw 32-byte random tokens are emailed once; only their SHA-256 digest is stored with `select: false` and a 15-minute expiry. Failed email sends roll back the stored token.
- **Cookie & Proxy Safety:** `HttpOnly`, `secure` (prod), matching `sameSite` on set/clear, and `trust proxy` enabled for accurate client IPs behind reverse proxies.
- **Request Hardening:** `helmet()`, strict parsed CORS allowlist, `50kb` JSON/urlencoded body limit, and sanitized `500` error responses in production.

---

## License

ISC
