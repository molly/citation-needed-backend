// One-time setup: creates (or updates) the site.standard.publication record for the site.
//
//   node createPublication.mjs
//
// Safe to re-run. The lexicon requires TID record keys, so instead of a fixed rkey this looks for an
// existing publication record with the site's URL and updates it in place. Name and description come
// from Ghost's site settings, and the icon is Ghost's site icon (Settings → Design → Brand → Publication
// icon). The theme's accent is Ghost's accent color; its other colors match the site theme's light
// mode. Fields set some other way are kept.

import { AtUri } from "@atproto/api";
import { adminApi, SITE_URL } from "./ghostAdmin.js";
import standardSite from "./standardSite.js";

const { PUBLICATION_COLLECTION, withAgent } = standardSite;

// From the theme's light mode (assets/built/screen.css): page background, body text, and button text
const BACKGROUND = "#ffffff";
const FOREGROUND = "#15171a";
const ACCENT_FOREGROUND = "#ffffff";

// "#0645AD" -> a site.standard.theme.color#rgb object
function rgb(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) {
    throw new Error(`Expected a #rrggbb color, got ${hex}`);
  }
  const [r, g, b] = match.slice(1).map((pair) => parseInt(pair, 16));
  return { $type: "site.standard.theme.color#rgb", r, g, b };
}

// Limit from the site.standard.publication lexicon
const MAX_ICON_BYTES = 1000000;

// Downloads the icon and uploads it to the PDS as a blob, returning the blob reference for the record
async function uploadIcon(agent, url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Couldn't download the site icon ${url}: HTTP ${res.status}`);
  }
  const mimeType = res.headers.get("content-type")?.split(";")[0].trim();
  if (!mimeType?.startsWith("image/")) {
    throw new Error(`Site icon ${url} isn't an image (content type ${mimeType})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length >= MAX_ICON_BYTES) {
    throw new Error(`Site icon ${url} is ${bytes.length} bytes; the publication icon must be under 1MB`);
  }
  const { data } = await agent.uploadBlob(bytes, { encoding: mimeType });
  console.log(`Uploaded icon from ${url} (${mimeType}, ${bytes.length} bytes).`);
  return data.blob;
}

const site = await adminApi.site.read();
const record = {
  $type: PUBLICATION_COLLECTION,
  url: SITE_URL,
  name: site.title,
  ...(site.description ? { description: site.description } : {}),
  basicTheme: {
    $type: "site.standard.theme.basic",
    background: rgb(BACKGROUND),
    foreground: rgb(FOREGROUND),
    accent: rgb(site.accent_color),
    accentForeground: rgb(ACCENT_FOREGROUND),
  },
};

const uri = await withAgent(async (agent) => {
  const repo = agent.session.did;

  if (site.icon) {
    record.icon = await uploadIcon(agent, site.icon);
  } else {
    console.log("Ghost has no site icon set; the publication will have no icon.");
  }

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
