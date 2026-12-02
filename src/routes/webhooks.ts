import { Router, raw } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "../db.js";
import { config } from "../config.js";
import { badRequest, unauthorized } from "../errors.js";

export const webhooksRouter = Router();

/**
 * Webhook receiver.
 *
 * Senders sign the raw request body with HMAC-SHA256 using the shared
 * secret and send:
 *   x-webhook-signature: sha256=<hex digest>
 *   x-delivery-id: <unique id per delivery attempt — retries reuse it>
 *   x-webhook-source: <sender name, optional>
 *
 * Idempotency: the delivery id is stored in a unique column. A redelivery
 * (same id) is acknowledged with 200 and `{ duplicate: true }` and the
 * side effect (recording the event) is NOT applied a second time.
 */
webhooksRouter.post(
  "/events",
  raw({ type: "application/json", limit: "256kb" }),
  async (req, res, next) => {
    try {
      const rawBody = req.body as Buffer;

      // 1. Verify the signature over the exact raw bytes.
      const signatureHeader = req.header("x-webhook-signature") ?? "";
      const provided = signatureHeader.replace(/^sha256=/, "");
      const expected = createHmac("sha256", config.webhookSecret)
        .update(rawBody)
        .digest("hex");
      const providedBuf = Buffer.from(provided, "utf8");
      const expectedBuf = Buffer.from(expected, "utf8");
      if (
        providedBuf.length !== expectedBuf.length ||
        !timingSafeEqual(providedBuf, expectedBuf)
      ) {
        throw unauthorized("Invalid webhook signature");
      }

      // 2. Delivery id is required — it is the idempotency key.
      const deliveryId = req.header("x-delivery-id");
      if (!deliveryId) {
        throw badRequest("Missing x-delivery-id header");
      }

      // 3. Duplicate delivery? Acknowledge without re-applying effects.
      const existing = await prisma.webhookEvent.findUnique({
        where: { deliveryId },
      });
      if (existing) {
        return res.json({ received: true, duplicate: true });
      }

      let parsed: { type?: unknown };
      try {
        parsed = JSON.parse(rawBody.toString("utf8")) as { type?: unknown };
      } catch {
        throw badRequest("Request body must be valid JSON");
      }
      const eventType =
        typeof parsed.type === "string" ? parsed.type : "unknown";

      // 4. Apply the effect exactly once: persist the processed event.
      try {
        await prisma.webhookEvent.create({
          data: {
            deliveryId,
            source: req.header("x-webhook-source") ?? "unknown",
            eventType,
            payload: rawBody.toString("utf8"),
          },
        });
      } catch (err) {
        // Unique-constraint race: a concurrent retry won — treat as duplicate.
        if ((err as { code?: string }).code === "P2002") {
          return res.json({ received: true, duplicate: true });
        }
        throw err;
      }

      return res.status(201).json({ received: true, duplicate: false });
    } catch (err) {
      return next(err);
    }
  },
);
