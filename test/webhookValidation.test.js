const request = require("supertest");
const express = require("express");

const { app } = require("../app");
const { ghostWebhook } = require("../auth");
const { makeSignature } = require("./helpers");
const ghostPostWebhook = require("./fixtures/ghostPostWebhook");

// Echoes the parsed body back so tests can check what handlers will see
const echoApp = express();
echoApp.post("/hook", ghostWebhook, (req, res) => res.json(req.body));

const postSigned = (target, path, rawBody, signature = makeSignature(rawBody)) =>
  request(target).post(path).set("Content-Type", "application/json").set("X-Ghost-Signature", signature).send(rawBody);

describe("test webhook validation", () => {
  test("app is working", async () => {
    const resp = await request(app).get("/api");
    expect(resp.statusCode).toBe(200);
  });

  test("require webhook signature", async () => {
    // No X-Ghost-Signature header
    const resp = await request(app).post("/api");
    expect(resp.statusCode).toBe(403);
    const error = JSON.parse(resp.text);
    expect(error.message).toBe("Ghost webhook signature missing from request");
  });

  test("require properly formatted webhook signature", async () => {
    // Malformed X-Ghost-Signature header
    const resp = await request(app).post("/api").set("X-Ghost-Signature", "");
    expect(resp.statusCode).toBe(403);
    const error = JSON.parse(resp.text);
    expect(error.message).toBe("Ghost webhook signature missing from request");
  });

  test("require properly formatted webhook signature with timestamp", async () => {
    // Malformed X-Ghost-Signature header
    const resp = await request(app).post("/api").set("X-Ghost-Signature", "sha256=sdf");
    expect(resp.statusCode).toBe(403);
    const error = JSON.parse(resp.text);
    expect(error.message).toBe("Malformed Ghost webhook signature");
  });

  test("require recent timestamp", async () => {
    const resp = await request(app)
      .post("/api")
      .set(
        "X-Ghost-Signature",
        "sha256=36bc5f48cd3f3897ed31dcc0cc59451b3cec50ba181363b8050031602e110268, t=1704389373915"
      );
    expect(resp.statusCode).toBe(403);
    const error = JSON.parse(resp.text);
    expect(error.message).toBe("Stale Ghost webhook");
  });

  test("valid webhook signature on a realistic post payload", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const resp = await postSigned(app, "/api", rawBody);
    expect(resp.statusCode).toBe(200);
  });

  test("handlers receive the parsed payload", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const resp = await postSigned(echoApp, "/hook", rawBody);
    expect(resp.statusCode).toBe(200);
    expect(resp.body).toEqual(ghostPostWebhook);
  });

  test("signature is checked over the exact bytes sent, not a re-serialization", async () => {
    // Same JSON value, different formatting: a re-serialize-then-hash implementation would fail this
    const rawBody = JSON.stringify(ghostPostWebhook, null, 2);
    const resp = await postSigned(echoApp, "/hook", rawBody);
    expect(resp.statusCode).toBe(200);
    expect(resp.body).toEqual(ghostPostWebhook);
  });

  test("reject a tampered body", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const signature = makeSignature(rawBody);
    const tampered = rawBody.replace("issue-99", "issue-98");
    const resp = await postSigned(app, "/api", tampered, signature);
    expect(resp.statusCode).toBe(403);
    expect(resp.body.message).toBe("Invalid Ghost webhook signature");
  });

  test("reject a tampered timestamp", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const timestamp = Date.now();
    const signature = makeSignature(rawBody, { timestamp }).replace(`t=${timestamp}`, `t=${timestamp + 1}`);
    const resp = await postSigned(app, "/api", rawBody, signature);
    expect(resp.statusCode).toBe(403);
    expect(resp.body.message).toBe("Invalid Ghost webhook signature");
  });

  test("reject a signature made with the wrong secret", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const resp = await postSigned(app, "/api", rawBody, makeSignature(rawBody, { secret: "not-the-secret" }));
    expect(resp.statusCode).toBe(403);
    expect(resp.body.message).toBe("Invalid Ghost webhook signature");
  });

  test("reject a truncated signature", async () => {
    const rawBody = JSON.stringify(ghostPostWebhook);
    const signature = makeSignature(rawBody).replace(/^sha256=([a-f0-9]{10})[a-f0-9]*/, "sha256=$1");
    const resp = await postSigned(app, "/api", rawBody, signature);
    expect(resp.statusCode).toBe(403);
    expect(resp.body.message).toBe("Invalid Ghost webhook signature");
  });

  test("accept payloads larger than express's default 100kb limit", async () => {
    const big = { post: { current: { ...ghostPostWebhook.post.current, html: "<p>x</p>".repeat(50000) } } };
    const rawBody = JSON.stringify(big);
    expect(Buffer.byteLength(rawBody)).toBeGreaterThan(100 * 1024);
    const resp = await postSigned(app, "/api", rawBody);
    expect(resp.statusCode).toBe(200);
  });

  test("reject a correctly signed body that isn't JSON", async () => {
    const resp = await postSigned(app, "/api", "{not json");
    expect(resp.statusCode).toBe(400);
    expect(resp.body.message).toBe("Ghost webhook body is not valid JSON");
  });
});
