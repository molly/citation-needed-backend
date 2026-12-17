const { logger, httpLogFormatter } = require("./logger");
const { ghostWebhook } = require("./auth");
const { formatCurrency, getHumanTime, getDaysUntilRenewal } = require("./helpers");
const { syncPost } = require("./standardSite");
const { createKeyedQueue } = require("./keyedQueue");
const { mailgunApiKey, stripeWebhookSecret, stripeLiveSecretKey } = require("./config");

const express = require("express");
const Mailgun = require("mailgun.js");
const stripe = require("stripe")(stripeLiveSecretKey);

const app = express();

const mailgun = new Mailgun(FormData);
const MAILGUN_DOMAIN = "mg.citationneeded.news";

app.get("/api", (_, res) => {
  // Dummy endpoint
  res.sendStatus(200);
});

app.post("/api", ghostWebhook, (_, res) => {
  // Dummy endpoint to test webhook validation
  res.sendStatus(200);
});

// Webhooks for the same post are processed one at a time, in the order they arrive
const postSyncQueue = createKeyedQueue();

// Receives Ghost's post.published, post.published.edited, post.unpublished, and post.deleted webhooks
// and syncs the post's standard.site record. Ghost doesn't say which event fired, but it doesn't need
// to: syncPost reconciles against the post's current state. For post.deleted, `current` is empty and
// the last known code injection comes from `previous`.
//
// Replies before syncing: Ghost times webhooks out after a couple of seconds and then retries, which
// would only cause duplicate work. Failures are logged; the next edit or a backfill run repairs them.
app.post("/api/ghostPost", ghostWebhook, (req, res) => {
  const { current = {}, previous = {} } = req.body?.post ?? {};
  const postId = current.id || previous.id;
  if (!postId) {
    logger.error({ message: "400: Ghost post webhook without a post ID", data: httpLogFormatter({ req }) });
    return res.status(400).send({ message: "Expected a Ghost post webhook payload" });
  }

  res.sendStatus(200);
  const lastKnownCodeinjectionHead = previous.codeinjection_head ?? current.codeinjection_head;
  postSyncQueue
    .run(postId, () => syncPost(postId, { lastKnownCodeinjectionHead }))
    .catch((error) => {
      console.error(error);
      logger.error({ message: "Failed to sync post to standard.site", data: { postId, error } });
    });
});

const processUpcomingInvoiceWebhook = async (event) => {
  const upcoming = event.data.object;
  const name = upcoming.customer_name;
  const email = upcoming.customer_email;

  const amount_due = upcoming.amount_due;
  const currency = upcoming.currency;
  const country = upcoming.account_country;

  const lineItem = upcoming.lines.data[0];
  const productId = lineItem.plan.product;
  const productDetails = await stripe.products.retrieve(productId);
  const tierName = productDetails.name;
  const interval = lineItem.plan.interval;
  if (interval === "month") {
    // Don't send emails for monthly subscribers, otherwise they'll get a renewal email every month
    return null;
  }

  const renewalDateSeconds = upcoming.next_payment_attempt;
  const renewalDate = new Date(renewalDateSeconds * 1000);
  const humanTime = getHumanTime(renewalDate);
  const daysUntilRenewal = getDaysUntilRenewal(renewalDate);

  let to;
  if (name) {
    to = `${name} <${email}>`;
  } else {
    to = `<${email}>`;
  }

  mg = mailgun.client({ username: "api", key: mailgunApiKey });
  const resp = await mg.messages.create(MAILGUN_DOMAIN, {
    from: "Citation Needed by Molly White <support@citationneeded.news>",
    to,
    subject: `Your subscription to Citation Needed will renew in ${daysUntilRenewal} day${
      daysUntilRenewal === 1 ? "" : "s"
    }`,
    template: "renewal",
    "h:List-Id": "Citation Needed by Molly White <citationneeded.news>",
    "h:X-Mailgun-Variables": JSON.stringify({
      renewal_date: humanTime,
      tier_name: tierName,
      subscription_amount: formatCurrency(country, currency, amount_due, true),
      subscription_interval: interval,
    }),
  });
  return resp;
};

app.post("/api/stripeWebhook", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const signature = req.headers["stripe-signature"];
    let event = req.body;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, stripeWebhookSecret);
    } catch (err) {
      logger.error({ message: "403: Invalid Stripe webhook signature", data: httpLogFormatter({ req, error: err }) });
      return res.status(403).send({ message: "Invalid Stripe webhook signature", error: err });
    }

    switch (event.type) {
      case "invoice.upcoming":
        const resp = await processUpcomingInvoiceWebhook(event);
        return res.sendStatus(200);
      default:
        return res.sendStatus(200);
    }
  } catch (error) {
    console.error(error);
    logger.error({
      message: "500: Exception thrown in Stripe webhook processing.",
      data: httpLogFormatter({ req, error }),
    });
    return res.status(500).send({ message: "Exception thrown in Stripe webhook processing." });
  }
});

module.exports = { app, processUpcomingInvoiceWebhook, postSyncQueue };
