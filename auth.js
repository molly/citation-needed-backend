const crypto = require("crypto");
const express = require("express");

const { logger, httpLogFormatter } = require("./logger");
const { ghostWebhookSecret } = require("./config");

const GHOST_WEBHOOK_HEADER = "X-Ghost-Signature";
const FIVE_MINUTES = 5 * 60 * 1000;

// Ghost post webhooks include the full post (html, lexical, etc.), which can easily exceed
// express.raw's default 100kb limit for long posts.
const GHOST_WEBHOOK_BODY_LIMIT = "10mb";

// Ghost signs the exact bytes it sends: HMAC-SHA256(secret, body + timestamp), so this must run
// on the raw body (see ghostWebhook below), not a re-serialized parsed object. On success,
// req.body is replaced with the parsed JSON payload.
function validateGhostWebhook(req, res, next) {
  try {
    const sigHeader = req.get(GHOST_WEBHOOK_HEADER);
    if (!sigHeader) {
      logger.error({ message: "403: Ghost webhook signature missing from request", data: httpLogFormatter({ req }) });
      return res.status(403).send({ message: "Ghost webhook signature missing from request" });
    }

    const match = /^sha256=([a-z0-9]*?), t=(\d+)$/.exec(sigHeader);
    if (!match) {
      logger.error({ message: "403: Malformed Ghost webhook signature", data: httpLogFormatter({ req }) });
      return res.status(403).send({ message: "Malformed Ghost webhook signature" });
    }
    const [, signature, timestampStr] = match;

    // Check timestamp is reasonably recent
    const timestamp = parseInt(timestampStr, 10);
    if (Math.abs(Date.now() - timestamp) > FIVE_MINUTES) {
      logger.error({ message: "403: Stale Ghost webhook", data: httpLogFormatter({ req }) });
      return res.status(403).send({ message: "Stale Ghost webhook" });
    }

    // Validate signature against the raw body bytes. express.raw leaves req.body undefined when
    // there's no body or the content type isn't JSON; that's signed as an empty body.
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const expected = crypto.createHmac("sha256", ghostWebhookSecret).update(rawBody).update(timestampStr).digest();
    const provided = Buffer.from(signature, "hex");
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
      logger.error({ message: "403: Invalid Ghost webhook signature", data: httpLogFormatter({ req }) });
      return res.status(403).send({ message: "Invalid Ghost webhook signature" });
    }

    try {
      req.body = JSON.parse(rawBody.toString("utf8"));
    } catch (error) {
      logger.error({ message: "400: Ghost webhook body is not valid JSON", data: httpLogFormatter({ req, error }) });
      return res.status(400).send({ message: "Ghost webhook body is not valid JSON" });
    }

    return next();
  } catch (error) {
    console.error(error);
    logger.error({
      message: "500: Exception thrown in Ghost webhook signature validation.",
      data: httpLogFormatter({ req, error }),
    });
    return res.status(500).send({ message: "Exception thrown in Ghost webhook signature validation." });
  }
}

// Middleware chain for Ghost webhook routes. Deliberately route-level rather than a global
// express.json(), which would break the Stripe route's raw-body signature check.
const ghostWebhook = [express.raw({ type: "application/json", limit: GHOST_WEBHOOK_BODY_LIMIT }), validateGhostWebhook];

module.exports = {
  ghostWebhook,
  validateGhostWebhook,
};
