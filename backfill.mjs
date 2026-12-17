// Creates site.standard.document records for every published post that doesn't have one yet.
//
//   node backfill.mjs --dry-run   # show what would be created, write nothing
//   node backfill.mjs             # do it
//   node backfill.mjs --post <slug> [--dry-run]   # just one post, e.g. to test the setup
//
// Resumable: posts that already have the <link rel="site.standard.document"> tag are skipped, so
// it can be stopped and re-run. Uses the same sync logic as the webhook. Avoid editing posts while
// it runs: a post edited at the same moment it's backfilled could end up with an extra record.

import config from "./config.js";
import { adminApi } from "./ghostAdmin.js";
import standardSite from "./standardSite.js";
import { findDocumentUri } from "./codeInjection.js";

const { buildDocumentRecord, shouldHaveDocument, syncPost } = standardSite;

const DELAY_MS = 1000;
const PAGE_SIZE = 50;

const dryRun = process.argv.includes("--dry-run");
const postFlagIndex = process.argv.indexOf("--post");
const onlySlug = postFlagIndex === -1 ? null : process.argv[postFlagIndex + 1];
if (postFlagIndex !== -1 && !/^[a-z0-9-]+$/.test(onlySlug ?? "")) {
  console.error("Usage: node backfill.mjs --post <slug>");
  process.exit(1);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const counts = { created: 0, alreadyTagged: 0, notPublic: 0, failed: 0, other: 0 };

if (dryRun) {
  console.log("Dry run: nothing will be written.\n");
}

let page = 1;
let seen = 0;
while (page) {
  const posts = await adminApi.posts.browse({
    filter: onlySlug ? `status:published+slug:${onlySlug}` : "status:published",
    order: "published_at asc",
    formats: "plaintext",
    include: "tags",
    limit: PAGE_SIZE,
    page,
  });

  for (const post of posts) {
    seen++;
    const label = `${post.published_at.slice(0, 10)} ${post.slug}`;
    if (findDocumentUri(post.codeinjection_head)) {
      counts.alreadyTagged++;
      continue;
    }
    if (!shouldHaveDocument(post)) {
      counts.notPublic++;
      console.log(`skip (visibility: ${post.visibility})  ${label}`);
      continue;
    }

    if (dryRun) {
      // Works before createPublication.mjs has been run
      const publicationUri = config.standardSitePublicationUri ?? "at://<publication not created yet>";
      const { textContent = "", ...rest } = buildDocumentRecord(post, publicationUri);
      console.log(`would create  ${label}`);
      console.log(JSON.stringify({ ...rest, textContent: `<${textContent.length} characters>` }, null, 2));
      counts.created++;
      continue;
    }

    try {
      const result = await syncPost(post.id);
      if (result.action === "created") {
        counts.created++;
        console.log(`created  ${label}  ${result.uri}`);
      } else {
        // e.g. a webhook tagged it after this page was fetched
        counts.other++;
        console.log(`${result.action}  ${label}`);
      }
    } catch (error) {
      counts.failed++;
      console.error(`FAILED  ${label}`, error);
    }
    await sleep(DELAY_MS);
  }

  page = posts.meta.pagination.next;
}

if (onlySlug && seen === 0) {
  console.error(`No published post with slug "${onlySlug}"`);
  process.exit(1);
}

console.log(
  `\n${dryRun ? "Would create" : "Created"}: ${counts.created}. Already tagged: ${counts.alreadyTagged}. ` +
    `Not public: ${counts.notPublic}. Other: ${counts.other}. Failed: ${counts.failed}.`
);
process.exit(counts.failed > 0 ? 1 : 0);
