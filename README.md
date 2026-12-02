# Node Task API

A production-shaped **Task Manager REST API** built with Node.js, Express, TypeScript and Prisma — with JWT authentication, per-user data isolation, validated input, a full automated test suite, and a **signed, idempotent webhook receiver**.

It is a small API on purpose: every part of it is the part clients actually pay for — auth that doesn't leak, validation that fails cleanly, webhooks that don't double-fire.

## Features

- **Auth** — register / login with bcrypt-hashed passwords, JWT bearer tokens, `GET /auth/me`. Login returns the same error for unknown email and wrong password (no user enumeration). Auth endpoints are rate-limited.
- **Tasks CRUD** — create, list (with optional `?status=` filter), read, update, delete. Tasks are strictly per-user: another user's task returns `404`, not `403`, so ids can't be probed.
- **Validation** — every request body is validated with Zod; failures return `400` with per-field details.
- **Webhooks** — `POST /webhooks/events` verifies an HMAC-SHA256 signature over the raw body (constant-time comparison) and is **idempotent**: each delivery carries an `x-delivery-id`; redeliveries are acknowledged with `200 { duplicate: true }` and the effect is never applied twice.
- **Health check** — `GET /health` reports API + database status.
- **Security basics** — Helmet headers, rate limiting on auth, body-size limits, secrets only via environment variables.

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 20+ (developed on Node 24) |
| Framework | Express 5 |
| Language | TypeScript (strict) |
| ORM | Prisma 6 |
| Database | PostgreSQL (production) / SQLite (local demo, zero setup) |
| Auth | JWT (`jsonwebtoken`) + `bcryptjs` |
| Validation | Zod |
| Tests | Vitest + Supertest |

## Case study — why it is built this way

**Problem.** Small products keep re-buying the same three backend pains:
login systems that leak which emails exist, forms that fail with a useless
"error", and payment/webhook integrations that apply the same event twice
when the sender retries. This API is a compact reference build for exactly
those three pains.

**Decisions, and what was rejected:**

- *Another user's task returns `404`, not `403`.* A 403 confirms the id
  exists and invites probing; a 404 says nothing. Rejected: the more common
  403, because "correct" semantics lose to not leaking data.
- *The webhook router is mounted before the JSON body parser.* HMAC
  signatures are computed over the **raw** body; parsing first would
  re-serialize the JSON and break verification. This ordering constraint is
  the single easiest thing to get wrong in Express, so it is enforced by
  structure and covered by a test, not by memory.
- *Idempotency lives in the database, not in memory.* A unique
  `deliveryId` column means a redelivery — even after a restart, even in a
  race — can never apply twice. Rejected: an in-memory Set (dies on
  restart, lies under concurrency).
- *SQLite locally, PostgreSQL in production, one provider line apart.*
  Zero-setup local development was worth more than pretending a demo needs
  a database server; Prisma keeps the switch honest.
- *No refresh tokens, no password reset in v1* — declared out of scope
  below rather than half-built. A smaller surface that is fully tested
  beats a larger one that is not.

**Friction worth knowing about.** The end-to-end suite caught the real
behaviour that matters: a duplicate webhook delivery returns `200
{duplicate:true}` *and the database still holds exactly one event row* —
the assertion is on the database state, not just the response, because the
response is the easy part to fake.

**Result.** 13/13 tests passing; real request/response captures from a
live run are in [docs/examples.md](docs/examples.md).

## Architecture

```mermaid
flowchart LR
    Client["Client / frontend"] -->|Bearer JWT| Tasks["/tasks routes"]
    Client -->|register · login| Auth["/auth routes"]
    Sender["External sender<br/>(payments, CRM…)"] -->|"x-webhook-signature<br/>x-delivery-id"| WH["/webhooks/events"]
    Auth --> DB[("Prisma → SQLite local<br/>PostgreSQL in production")]
    Tasks --> DB
    WH -->|"verify HMAC over raw body<br/>then dedupe on deliveryId"| DB
    Tasks -.->|"requireAuth middleware"| Auth
```

```
src/
  app.ts            Express app factory (middleware order matters: the
                    webhook router is mounted before the JSON parser so
                    it receives the raw body for signature verification)
  server.ts         Entry point
  config.ts         Environment configuration (fail-fast on missing secrets)
  db.ts             Shared Prisma Client instance
  errors.ts         HttpError helpers (400/401/404/409)
  schemas.ts        Zod request schemas
  middleware/
    auth.ts         requireAuth — verifies the Bearer JWT
    validate.ts     validateBody — Zod validation → clean 400s
    errorHandler.ts Central error handler + 404 handler
  routes/
    auth.ts         /auth/*
    tasks.ts        /tasks/*
    webhooks.ts     /webhooks/events — HMAC verify + idempotency
prisma/
  schema.prisma     User, Task (status enum), WebhookEvent (unique deliveryId)
tests/
  api.test.ts       13 end-to-end tests (auth, CRUD, isolation, webhooks)
```

## Run it locally

```bash
npm install
cp .env.example .env          # defaults work out of the box for SQLite
npx prisma db push            # create the local database schema
npm run dev                   # http://localhost:3000  (or: npm run build && npm start)
```

Run the tests:

```bash
npm test                      # 13 tests, uses its own test.db
```

### Switching to PostgreSQL

1. In `prisma/schema.prisma`, change the datasource provider to `"postgresql"`.
2. Set `DATABASE_URL="postgresql://user:password@host:5432/node_task_api?schema=public"`.
3. Run `npx prisma migrate deploy` (or `db push` on a fresh database).

No application code changes — all data access goes through Prisma.

## API reference

All responses are JSON. Errors look like `{ "error": "message", "details": { ... } }`.

### Auth

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/auth/register` | — | Create account → `201 { user, token }` |
| POST | `/auth/login` | — | Log in → `200 { user, token }` |
| GET | `/auth/me` | Bearer | Current user |

```bash
curl -X POST localhost:3000/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Alice","email":"alice@example.com","password":"password123"}'
# → 201 { "user": { "id": "…", "email": "alice@example.com", "name": "Alice" }, "token": "eyJ…" }
```

### Tasks (all require `Authorization: Bearer <token>`)

| Method | Endpoint | Description |
|---|---|---|
| POST | `/tasks` | Create → `201` |
| GET | `/tasks` | List my tasks (optional `?status=TODO\|IN_PROGRESS\|DONE`) |
| GET | `/tasks/:id` | One of my tasks (`404` if not mine) |
| PATCH | `/tasks/:id` | Partial update |
| DELETE | `/tasks/:id` | Delete → `204` |

```bash
curl -X POST localhost:3000/tasks \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"Ship the API","description":"v1","status":"IN_PROGRESS","dueDate":"2026-12-20T00:00:00.000Z"}'
```

Task shape: `{ id, title, description, status, dueDate, ownerId, createdAt, updatedAt }`.

### Webhooks

| Method | Endpoint | Description |
|---|---|---|
| POST | `/webhooks/events` | Signed, idempotent webhook receiver |

Headers the sender must provide:

| Header | Meaning |
|---|---|
| `x-webhook-signature` | `sha256=<HMAC-SHA256 hex of the raw body, keyed with WEBHOOK_SECRET>` |
| `x-delivery-id` | Unique id per delivery — **retries must reuse the same id** |
| `x-webhook-source` | Sender name (optional, stored for traceability) |

Responses: `201 { received: true, duplicate: false }` the first time, `200 { received: true, duplicate: true }` on redelivery, `401` on a bad signature, `400` on a missing delivery id or invalid JSON.

### Health

`GET /health` → `200 { status: "ok", db: "up", timestamp }` (or `503` when the database is unreachable).

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `file:./dev.db` for local SQLite; a Postgres URL in production |
| `JWT_SECRET` | yes | Long random string |
| `WEBHOOK_SECRET` | yes | Shared secret senders sign webhooks with |
| `JWT_EXPIRES_IN` | no | Default `7d` |
| `PORT` | no | Default `3000` |
| `NODE_ENV` | no | `development` / `production` |

## Deployment

Deployment configuration is included but nothing is deployed yet:

- **Docker**: `docker build -t node-task-api . && docker run --env-file .env -p 3000:3000 node-task-api`
- **Render** (free tier): `render.yaml` defines the web service; set `DATABASE_URL` (Render Postgres), `JWT_SECRET` and `WEBHOOK_SECRET` in the dashboard, and switch the Prisma provider to PostgreSQL as described above.

## Deliberately out of scope (v1)

Refresh tokens / logout revocation, password reset, email verification, roles/permissions beyond ownership, pagination cursors (list is small by design), and a webhook retry *sender* — this API demonstrates the receiver side, which is the part that must never double-apply effects.
