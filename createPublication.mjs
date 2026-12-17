// One-time setup: creates (or updates) the site.standard.publication record for the site.
//
//   node createPublication.mjs
//
// Safe to re-run. The lexicon requires TID record keys, so instead of a fixed rkey this looks for an
// existing publication record with the site's URL and updates it in place. Name and description come
// from Ghost's site settings. Fields set some other way (an icon, a theme) are kept.

import { AtUri } from "@atproto/api";
import { adminApi, SITE_URL } from "./ghostAdmin.js";
import standardSite from "./standardSite.js";

const { PUBLICATION_COLLECTION, withAgent } = standardSite;

const site = await adminApi.site.read();
const record = {
  $type: PUBLICATION_COLLECTION,
  url: SITE_URL,
  name: site.title,
  ...(site.description ? { description: site.description } : {}),
};

const uri = await withAgent(async (agent) => {
  const repo = agent.session.did;

  const existing = [];
  let cursor;
  do {
    const { data } = await agent.com.atproto.repo.listRecords({ repo, collection: PUBLICATION_COLLECTION, limit: 100, cursor });
    existing.push(...data.records.filter((r) => r.value.url?.replace(/\/$/, "") === SITE_URL));
    cursor = data.cursor;
  } while (cursor);

  if (existing.length > 1) {
    throw new Error(
      `Found ${existing.length} publication records for ${SITE_URL}; delete the extras first:\n` +
        existing.map((r) => `  ${r.uri}`).join("\n")
    );
  }

  if (existing.length === 1) {
    const [current] = existing;
    const { data } = await agent.com.atproto.repo.putRecord({
      repo,
      collection: PUBLICATION_COLLECTION,
      rkey: new AtUri(current.uri).rkey,
      record: { ...current.value, ...record },
    });
    console.log("Updated existing publication record.");
    return data.uri;
  }

  const { data } = await agent.com.atproto.repo.createRecord({ repo, collection: PUBLICATION_COLLECTION, record });
  console.log("Created publication record.");
  return data.uri;
});

console.log(`
Publication URI: ${uri}

1. Add to config.js:
     standardSitePublicationUri: "${uri}",

2. Add to the nginx server block for www.citationneeded.news:
     location = /.well-known/site.standard.publication {
         default_type text/plain;
         return 200 "${uri}";
     }

Check the record at https://pdsls.dev/${uri}
`);
process.exit(0);
