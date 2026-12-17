// Publishes Ghost posts as site.standard.document records (https://standard.site/) in the AT Protocol
// repo configured in config.js.
//
// There's no database: each post's record AT-URI lives in the post itself, as the
// <link rel="site.standard.document"> verification tag in its codeinjection_head (see codeInjection.js).
// syncPost() reconciles a post's current state in Ghost with the PDS, so it's safe to run any number
// of times, in any order, for any webhook event.

const { isDeepStrictEqual } = require("util");
const { AtpAgent, AtUri } = require("@atproto/api");

const config = require("./config");
const { logger } = require("./logger");
const { adminApi, SITE_URL } = require("./ghostAdmin");
const { findDocumentUri, setDocumentLink, removeDocumentLink } = require("./codeInjection");

const DOCUMENT_COLLECTION = "site.standard.document";
const PUBLICATION_COLLECTION = "site.standard.publication";

// Fields this module writes. Any other fields on an existing record (e.g. a bskyPostRef or coverImage
// added some other way) are preserved on update.
const MANAGED_FIELDS = [
  "$type",
  "site",
  "title",
  "publishedAt",
  "path",
  "description",
  "textContent",
  "tags",
  "updatedAt",
];

const CODE_INJECTION_WRITE_ATTEMPTS = 3;

// ---------------------------------------------------------------------------------------------------
// Session

let agent = null;
let loginPromise = null;

async function login() {
  const { atprotoService, atprotoIdentifier, atprotoAppPassword } = config;
  if (!atprotoService || !atprotoIdentifier || !atprotoAppPassword) {
    throw new Error("atprotoService, atprotoIdentifier, and atprotoAppPassword must be set in config.js");
  }
  const newAgent = new AtpAgent({ service: atprotoService });
  await newAgent.login({ identifier: atprotoIdentifier, password: atprotoAppPassword });
  agent = newAgent;
  return newAgent;
}

async function getAgent() {
  if (agent && agent.session) {
    return agent;
  }
  if (!loginPromise) {
    loginPromise = login().finally(() => {
      loginPromise = null;
    });
  }
  return loginPromise;
}

// The agent refreshes expired access tokens by itself. This catches the case where the session can't
// be refreshed (refresh token expired or revoked) and logs in again.
const isAuthError = (err) =>
  err &&
  (err.status === 401 || ["ExpiredToken", "InvalidToken", "AuthenticationRequired"].includes(err.error));

async function withAgent(fn) {
  const currentAgent = await getAgent();
  try {
    return await fn(currentAgent);
  } catch (err) {
    if (!isAuthError(err)) {
      throw err;
    }
    logger.info({ message: "AT Protocol session is no longer valid; logging in again", data: { error: err.message } });
    agent = null;
    return fn(await getAgent());
  }
}

async function getDid() {
  return (await getAgent()).session.did;
}

// For tests
function resetSession() {
  agent = null;
  loginPromise = null;
}

// ---------------------------------------------------------------------------------------------------
// Building records

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function truncateGraphemes(str, maxGraphemes) {
  const graphemes = Array.from(segmenter.segment(str), (s) => s.segment);
  return graphemes.length > maxGraphemes ? graphemes.slice(0, maxGraphemes).join("") : str;
}

// Public tag names only; internal tags (#name) are Ghost-specific and the spec advises against hashtags
const publicTagNames = (tags = []) =>
  tags
    .filter((tag) => tag.visibility === "public" && !tag.name.startsWith("#"))
    .map((tag) => truncateGraphemes(tag.name, 128));

// Path relative to the publication URL, taken from Ghost's own permalink so it always matches
function documentPath(post) {
  const url = new URL(post.url);
  if (url.origin !== SITE_URL) {
    throw new Error(`Post ${post.id} URL ${post.url} isn't on ${SITE_URL}`);
  }
  return url.pathname;
}

// Builds a site.standard.document record from a Ghost post fetched through the Admin API with
// formats=plaintext and tags included.
function buildDocumentRecord(post, publicationUri) {
  if (!publicationUri) {
    throw new Error("standardSitePublicationUri must be set in config.js (run createPublication.mjs)");
  }
  const record = {
    $type: DOCUMENT_COLLECTION,
    site: publicationUri,
    title: truncateGraphemes(post.title, 500),
    publishedAt: new Date(post.published_at).toISOString(),
    path: documentPath(post),
  };
  const description = post.custom_excerpt || post.excerpt;
  if (description) {
    record.description = truncateGraphemes(description, 3000);
  }
  if (post.plaintext) {
    record.textContent = post.plaintext;
  }
  const tags = publicTagNames(post.tags);
  if (tags.length > 0) {
    record.tags = tags;
  }
  if (post.updated_at) {
    record.updatedAt = new Date(post.updated_at).toISOString();
  }
  // TODO: coverImage. Needs feature_image downloaded, resized if necessary, and uploaded as a blob
  // under 1MB with agent.uploadBlob().
  return record;
}

// Replaces the managed fields of an existing record with freshly built ones, keeping everything else
function mergeDocumentRecord(existing, built) {
  const merged = { ...existing };
  for (const field of MANAGED_FIELDS) {
    delete merged[field];
  }
  return { ...merged, ...built };
}

// updatedAt is ignored: Ghost bumps updated_at for changes that don't affect the record (including
// this module's own code injection writes), and those shouldn't cause a write.
const sameContent = (a, b) => {
  const { updatedAt: _a, ...restA } = a;
  const { updatedAt: _b, ...restB } = b;
  return isDeepStrictEqual(restA, restB);
};

// Only public, published posts get a record. Anything else (drafts, scheduled, email-only, or
// members-only posts whose full text shouldn't be published) shouldn't have one.
const shouldHaveDocument = (post) => post.status === "published" && post.visibility === "public";

// ---------------------------------------------------------------------------------------------------
// PDS operations

async function getDocument(rkey) {
  return withAgent(async (a) => {
    try {
      const { data } = await a.com.atproto.repo.getRecord({ repo: a.session.did, collection: DOCUMENT_COLLECTION, rkey });
      return data.value;
    } catch (err) {
      if (err.error === "RecordNotFound") {
        return null;
      }
      throw err;
    }
  });
}

async function createDocument(record) {
  return withAgent(async (a) => {
    const { data } = await a.com.atproto.repo.createRecord({
      repo: a.session.did,
      collection: DOCUMENT_COLLECTION,
      record,
    });
    return data.uri;
  });
}

async function putDocument(rkey, record) {
  return withAgent(async (a) => {
    const { data } = await a.com.atproto.repo.putRecord({
      repo: a.session.did,
      collection: DOCUMENT_COLLECTION,
      rkey,
      record,
    });
    return data.uri;
  });
}

// Succeeds whether or not the record exists
async function deleteDocument(rkey) {
  return withAgent((a) => a.com.atproto.repo.deleteRecord({ repo: a.session.did, collection: DOCUMENT_COLLECTION, rkey }));
}

// The rkey of the document record named in codeinjection_head, if it's a document in our own repo.
// A tag pointing anywhere else isn't ours to update or delete.
async function ownDocumentRkey(codeinjectionHead) {
  const uri = findDocumentUri(codeinjectionHead);
  if (!uri) {
    return null;
  }
  let parsed;
  try {
    parsed = new AtUri(uri);
  } catch {
    logger.warn({ message: "Ignoring malformed site.standard.document link", data: { uri } });
    return null;
  }
  if (parsed.collection !== DOCUMENT_COLLECTION || !parsed.rkey || parsed.host !== (await getDid())) {
    logger.warn({ message: "Ignoring site.standard.document link that isn't a document in our repo", data: { uri } });
    return null;
  }
  return parsed.rkey;
}

// ---------------------------------------------------------------------------------------------------
// Ghost operations

async function fetchPost(id) {
  try {
    return await adminApi.posts.read({ id }, { formats: "plaintext", include: "tags" });
  } catch (err) {
    if (err.type === "NotFoundError") {
      return null;
    }
    throw err;
  }
}

// Applies transform to the post's codeinjection_head. Re-fetches right before each edit, since Ghost
// rejects edits whose updated_at is stale, and retries if the post changed in between.
async function updateCodeInjection(postId, transform) {
  for (let attempt = 1; ; attempt++) {
    const post = await fetchPost(postId);
    if (!post) {
      throw new Error(`Post ${postId} disappeared while updating its code injection`);
    }
    const newHead = transform(post.codeinjection_head);
    if (newHead === post.codeinjection_head) {
      return;
    }
    try {
      await adminApi.posts.edit({ id: post.id, updated_at: post.updated_at, codeinjection_head: newHead });
      return;
    } catch (err) {
      if (err.type !== "UpdateCollisionError" || attempt >= CODE_INJECTION_WRITE_ATTEMPTS) {
        throw err;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Sync

async function createDocumentForPost(post, record) {
  const uri = await createDocument(record);
  try {
    await updateCodeInjection(post.id, (head) => setDocumentLink(head, uri));
  } catch (err) {
    // Without the tag nothing points at the new record, and the next sync would create another one.
    // Remove it so a retry starts clean.
    await deleteDocument(new AtUri(uri).rkey).catch((deleteError) =>
      logger.error({ message: "Failed to clean up orphaned site.standard.document", data: { uri, error: deleteError } })
    );
    throw err;
  }
  logger.info({ message: "Created site.standard.document", data: { postId: post.id, uri } });
  return { action: "created", uri };
}

async function upsertDocument(post, rkey) {
  const record = buildDocumentRecord(post, config.standardSitePublicationUri);
  if (rkey) {
    const existing = await getDocument(rkey);
    if (existing) {
      const merged = mergeDocumentRecord(existing, record);
      if (sameContent(existing, merged)) {
        return { action: "unchanged" };
      }
      const uri = await putDocument(rkey, merged);
      logger.info({ message: "Updated site.standard.document", data: { postId: post.id, uri } });
      return { action: "updated", uri };
    }
    // The post points at a record that no longer exists; replace the tag with a new one
    logger.warn({ message: "Post's site.standard.document record is missing; recreating", data: { postId: post.id, rkey } });
  }
  return createDocumentForPost(post, record);
}

async function removeDocument(post, rkey) {
  if (!rkey) {
    return { action: "none" };
  }
  await deleteDocument(rkey);
  await updateCodeInjection(post.id, removeDocumentLink);
  logger.info({ message: "Deleted site.standard.document", data: { postId: post.id, rkey } });
  return { action: "deleted" };
}

// Brings the PDS in line with the post's current state in Ghost. lastKnownCodeinjectionHead is used
// only if the post has been deleted from Ghost (it comes from the post.deleted webhook payload).
async function syncPost(postId, { lastKnownCodeinjectionHead } = {}) {
  const post = await fetchPost(postId);
  if (!post) {
    const rkey = await ownDocumentRkey(lastKnownCodeinjectionHead);
    if (!rkey) {
      return { action: "none" };
    }
    await deleteDocument(rkey);
    logger.info({ message: "Deleted site.standard.document for deleted post", data: { postId, rkey } });
    return { action: "deleted" };
  }

  const rkey = await ownDocumentRkey(post.codeinjection_head);
  if (shouldHaveDocument(post)) {
    return upsertDocument(post, rkey);
  }
  return removeDocument(post, rkey);
}

module.exports = {
  DOCUMENT_COLLECTION,
  PUBLICATION_COLLECTION,
  SITE_URL,
  buildDocumentRecord,
  getAgent,
  withAgent,
  mergeDocumentRecord,
  resetSession,
  sameContent,
  shouldHaveDocument,
  syncPost,
};
