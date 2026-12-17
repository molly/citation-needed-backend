const crypto = require("crypto");
const { ghostWebhookSecret } = require("../config");

// Signs a raw body string the way Ghost does: HMAC-SHA256(secret, body + timestamp).
const makeSignature = (rawBody, { timestamp = Date.now(), secret = ghostWebhookSecret } = {}) => {
  const signature = crypto.createHmac("sha256", secret).update(`${rawBody}${timestamp}`).digest("hex");
  return `sha256=${signature}, t=${timestamp}`;
};

module.exports = { makeSignature };
