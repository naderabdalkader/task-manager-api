# Live examples — captured from a real run

These are not mock-ups. They were captured on 2026-12-02 from the compiled
server (`node dist/src/server.js`) running against the local SQLite database,
using the exact endpoints documented in the README. The JWT is truncated for
display; everything else is verbatim.

### GET /health
HTTP 200
```json
{
  "status": "ok",
  "db": "up",
  "timestamp": "2026-12-02T17:02:24.068Z"
}
```

### POST /auth/register
HTTP 201
```json
{
  "user": {
    "id": "cmx6diyvc0000zs1bl9mcc2ie",
    "email": "mona@example.com",
    "name": "Mona Adel"
  },
  "token": "eyJhbGciOiJIUzI1NiIsInR5…"
}
```

### POST /tasks (Bearer token)
HTTP 201
```json
{
  "task": {
    "id": "cmx6diyyf0002zs1bkvvl5ru2",
    "title": "Renew clinic hosting",
    "description": "Expires Dec 30 — renew before the holiday closure",
    "status": "IN_PROGRESS",
    "dueDate": "2026-12-28T00:00:00.000Z",
    "ownerId": "cmx6diyvc0000zs1bl9mcc2ie",
    "createdAt": "2026-12-02T17:02:24.375Z",
    "updatedAt": "2026-12-02T17:02:24.375Z"
  }
}
```

### POST /tasks — invalid body (missing title)
HTTP 400 — validation errors are per-field, so a client can show them next to
the exact input that failed:
```json
{
  "error": "Validation failed",
  "details": {
    "title": [
      "Invalid input: expected string, received undefined"
    ]
  }
}
```

### POST /webhooks/events — first delivery
HTTP 201
```json
{
  "received": true,
  "duplicate": false
}
```

### POST /webhooks/events — same delivery retried (same `x-delivery-id`)
HTTP 200 — acknowledged, **not** applied a second time:
```json
{
  "received": true,
  "duplicate": true
}
```

### POST /webhooks/events — bad signature
HTTP 401 — and nothing is recorded in the database:
```json
{
  "error": "Invalid webhook signature"
}
```

## Test suite

`npm test` — 13/13 passing (Vitest + Supertest): auth flow (5), tasks CRUD
and cross-user isolation (3), validation and webhook behaviour (5), including
the duplicate-delivery case asserting the database still holds exactly one
event row.
