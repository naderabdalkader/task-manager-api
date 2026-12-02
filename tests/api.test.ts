import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";

const app = createApp();

beforeAll(async () => {
  // Create the test schema from prisma/schema.prisma (idempotent).
  execSync("node_modules/.bin/prisma db push --skip-generate", {
    stdio: "ignore",
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
  });
  await prisma.webhookEvent.deleteMany();
  await prisma.task.deleteMany();
  await prisma.user.deleteMany();
});

async function registerUser(email = "alice@example.com") {
  const res = await request(app)
    .post("/auth/register")
    .send({ name: "Alice", email, password: "password123" });
  expect(res.status).toBe(201);
  return res.body as { user: { id: string; email: string }; token: string };
}

describe("health", () => {
  it("reports ok with db up", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.db).toBe("up");
  });
});

describe("auth flow", () => {
  it("registers, logs in, and returns the current user", async () => {
    const { token, user } = await registerUser();
    expect(user.email).toBe("alice@example.com");

    const login = await request(app)
      .post("/auth/login")
      .send({ email: "alice@example.com", password: "password123" });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTypeOf("string");

    const me = await request(app)
      .get("/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("alice@example.com");
  });

  it("rejects duplicate registration with 409", async () => {
    const res = await request(app)
      .post("/auth/register")
      .send({ name: "Alice 2", email: "alice@example.com", password: "password123" });
    expect(res.status).toBe(409);
  });

  it("rejects wrong password with 401", async () => {
    const res = await request(app)
      .post("/auth/login")
      .send({ email: "alice@example.com", password: "wrong-password" });
    expect(res.status).toBe(401);
  });

  it("rejects invalid registration payload with 400", async () => {
    const res = await request(app)
      .post("/auth/register")
      .send({ name: "", email: "not-an-email", password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
  });

  it("rejects requests without a token with 401", async () => {
    const res = await request(app).get("/tasks");
    expect(res.status).toBe(401);
  });
});

describe("tasks CRUD (per-user)", () => {
  it("creates, reads, updates, lists and deletes a task", async () => {
    const { token } = await registerUser("bob@example.com");
    const auth = { Authorization: `Bearer ${token}` };

    const created = await request(app)
      .post("/tasks")
      .set(auth)
      .send({ title: "Write report", description: "Q4 summary", dueDate: "2026-12-20T00:00:00.000Z" });
    expect(created.status).toBe(201);
    expect(created.body.task.status).toBe("TODO");
    const id = created.body.task.id as string;

    const fetched = await request(app).get(`/tasks/${id}`).set(auth);
    expect(fetched.status).toBe(200);
    expect(fetched.body.task.title).toBe("Write report");

    const updated = await request(app)
      .patch(`/tasks/${id}`)
      .set(auth)
      .send({ status: "IN_PROGRESS" });
    expect(updated.status).toBe(200);
    expect(updated.body.task.status).toBe("IN_PROGRESS");

    const list = await request(app).get("/tasks").set(auth);
    expect(list.status).toBe(200);
    expect(list.body.tasks).toHaveLength(1);

    const removed = await request(app).delete(`/tasks/${id}`).set(auth);
    expect(removed.status).toBe(204);

    const gone = await request(app).get(`/tasks/${id}`).set(auth);
    expect(gone.status).toBe(404);
  });

  it("does not leak another user's task (404, not 403)", async () => {
    const owner = await registerUser("carol@example.com");
    const other = await registerUser("dave@example.com");
    const created = await request(app)
      .post("/tasks")
      .set({ Authorization: `Bearer ${owner.token}` })
      .send({ title: "Private task" });
    const id = created.body.task.id as string;

    const res = await request(app)
      .get(`/tasks/${id}`)
      .set({ Authorization: `Bearer ${other.token}` });
    expect(res.status).toBe(404);

    const otherList = await request(app)
      .get("/tasks")
      .set({ Authorization: `Bearer ${other.token}` });
    expect(otherList.body.tasks).toHaveLength(0);
  });

  it("rejects an invalid status value with 400", async () => {
    const { token } = await registerUser("erin@example.com");
    const res = await request(app)
      .post("/tasks")
      .set({ Authorization: `Bearer ${token}` })
      .send({ title: "Bad status", status: "WHENEVER" });
    expect(res.status).toBe(400);
  });
});

describe("webhook receiver (HMAC + idempotency)", () => {
  const secret = "test-webhook-secret";
  const payload = JSON.stringify({ type: "demo.ping", data: { n: 1 } });
  const sign = (body: string) =>
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  function sendWebhook(deliveryId: string, signature: string, body = payload) {
    return request(app)
      .post("/webhooks/events")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", signature)
      .set("x-delivery-id", deliveryId)
      .set("x-webhook-source", "test-suite")
      .send(body);
  }

  it("accepts a correctly signed delivery once", async () => {
    const res = await sendWebhook("delivery-1", sign(payload));
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ received: true, duplicate: false });
    const count = await prisma.webhookEvent.count({
      where: { deliveryId: "delivery-1" },
    });
    expect(count).toBe(1);
  });

  it("acknowledges a duplicate delivery without duplicating the effect", async () => {
    const res = await sendWebhook("delivery-1", sign(payload));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, duplicate: true });
    const count = await prisma.webhookEvent.count({
      where: { deliveryId: "delivery-1" },
    });
    expect(count).toBe(1);
  });

  it("rejects a bad signature with 401 and records nothing", async () => {
    const res = await sendWebhook("delivery-2", "sha256=deadbeef");
    expect(res.status).toBe(401);
    const count = await prisma.webhookEvent.count({
      where: { deliveryId: "delivery-2" },
    });
    expect(count).toBe(0);
  });

  it("rejects a signed delivery without a delivery id with 400", async () => {
    const res = await request(app)
      .post("/webhooks/events")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", sign(payload))
      .send(payload);
    expect(res.status).toBe(400);
  });
});
