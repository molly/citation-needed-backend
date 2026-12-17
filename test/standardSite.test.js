const request = require("supertest");
const nock = require("nock");

const TEST_DID = "did:plc:testmolly";
const PUBLICATION_URI = `at://${TEST_DID}/site.standard.publication/3lpubpubpub2a`;
const PDS = "https://pds.example.test";

jest.mock("../config", () => ({
  ...jest.requireActual("../config"),
  atprotoService: "https://pds.example.test",
  atprotoIdentifier: "molly.example.test",
  atprotoAppPassword: "test-app-password",
  standardSitePublicationUri: "at://did:plc:testmolly/site.standard.publication/3lpubpubpub2a",
}));

const { app, postSyncQueue } = require("../app");
const { logger } = require("../logger");
const standardSite = require("../standardSite");
const { buildDocumentRecord, mergeDocumentRecord, sameContent, syncPost } = standardSite;
const { makeDocumentLinkTag } = require("../codeInjection");
const { makePost } = require("./fixtures/ghostAdminPost");
const { makeSignature } = require("./helpers");

const GHOST = "https://www.citationneeded.news";
const POST_PATH = (id) => `/ghost/api/admin/posts/${id}/`;
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const RKEY = "3lxyzabc2222a";
const DOC_URI = `at://${TEST_DID}/site.standard.document/${RKEY}`;
const OTHER_CONTENT = '<meta name="existing" content="keep me">';

// --- mock helpers ---------------------------------------------------------------------------------

const ghost = () => nock(GHOST);
const pds = () => nock(PDS);

const mockLogin = (scope = pds()) =>
  scope.post("/xrpc/com.atproto.server.createSession").reply(200, {
    did: TEST_DID,
    handle: "molly.example.test",
    accessJwt: "access-token",
    refreshJwt: "refresh-token",
    active: true,
  });

const mockGetPost = (post, scope = ghost()) => scope.get(POST_PATH(post.id)).query(true).reply(200, { posts: [post] });
const mockPostNotFound = (id, scope = ghost()) =>
  scope
    .get(POST_PATH(id))
    .query(true)
    .reply(404, { errors: [{ message: "Post not found.", type: "NotFoundError" }] });

// Captures the body of a Ghost post edit (the post ID is in the URL, not the body)
const mockEditPost = (post, captured, scope = ghost()) =>
  scope.put(POST_PATH(post.id)).reply(200, (_, body) => {
    captured.push(body.posts[0]);
    return { posts: [{ ...post, ...body.posts[0], updated_at: "2026-12-15T14:06:00.000Z" }] };
  });

const mockGetRecord = (value, scope = pds()) =>
  scope
    .get("/xrpc/com.atproto.repo.getRecord")
    .query({ repo: TEST_DID, collection: "site.standard.document", rkey: RKEY })
    .reply(200, { uri: DOC_URI, cid: CID, value });
const mockRecordNotFound = (scope = pds()) =>
  scope
    .get("/xrpc/com.atproto.repo.getRecord")
    .query(true)
    .reply(400, { error: "RecordNotFound", message: "Could not locate record" });

const mockCreateRecord = (captured, { uri = DOC_URI } = {}, scope = pds()) =>
  scope.post("/xrpc/com.atproto.repo.createRecord").reply(200, (_, body) => {
    captured.push(body);
    return { uri, cid: CID };
  });
const mockPutRecord = (captured, scope = pds()) =>
  scope.post("/xrpc/com.atproto.repo.putRecord").reply(200, (_, body) => {
    captured.push(body);
    return { uri: DOC_URI, cid: CID };
  });
const mockDeleteRecord = (captured, scope = pds()) =>
  scope.post("/xrpc/com.atproto.repo.deleteRecord").reply(200, (_, body) => {
    captured.push(body);
    return {};
  });

const sendWebhook = (payload) => {
  const rawBody = JSON.stringify(payload);
  return request(app)
    .post("/api/ghostPost")
    .set("Content-Type", "application/json")
    .set("X-Ghost-Signature", makeSignature(rawBody))
    .send(rawBody);
};

// --- setup ----------------------------------------------------------------------------------------

let errorSpy;

beforeAll(() => {
  nock.disableNetConnect();
  nock.enableNetConnect("127.0.0.1");
});

afterAll(() => {
  nock.enableNetConnect();
});

beforeEach(() => {
  standardSite.resetSession();
  errorSpy = jest.spyOn(logger, "error").mockImplementation(() => {});
  jest.spyOn(logger, "warn").mockImplementation(() => {});
  jest.spyOn(logger, "info").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  const pending = nock.pendingMocks();
  nock.cleanAll();
  jest.restoreAllMocks();
  expect(pending).toEqual([]);
});

// --- record building ------------------------------------------------------------------------------

describe("buildDocumentRecord", () => {
  test("builds a record from a Ghost post", () => {
    expect(buildDocumentRecord(makePost(), PUBLICATION_URI)).toEqual({
      $type: "site.standard.document",
      site: PUBLICATION_URI,
      title: "Issue 99 – “Crypto’s” big week 🚀",
      publishedAt: "2026-12-15T14:00:00.000Z",
      path: "/issue-99/",
      description: "A week of nonsense, summarized.",
      textContent: "Hello — world.\n\nSecond paragraph.",
      tags: ["Crypto recaps"],
      updatedAt: "2026-12-15T14:05:12.000Z",
    });
  });

  test("falls back to Ghost's generated excerpt", () => {
    const record = buildDocumentRecord(makePost({ custom_excerpt: null }), PUBLICATION_URI);
    expect(record.description).toBe("Hello — world. Second paragraph.");
  });

  test("omits empty optional fields", () => {
    const record = buildDocumentRecord(
      makePost({ custom_excerpt: null, excerpt: "", plaintext: "", tags: [] }),
      PUBLICATION_URI
    );
    expect(record).not.toHaveProperty("description");
    expect(record).not.toHaveProperty("textContent");
    expect(record).not.toHaveProperty("tags");
  });

  test("skips internal tags, including any public tag written with a hashtag", () => {
    const tags = [
      { name: "Noted", visibility: "public" },
      { name: "#hidden", visibility: "internal" },
      { name: "#weird", visibility: "public" },
    ];
    expect(buildDocumentRecord(makePost({ tags }), PUBLICATION_URI).tags).toEqual(["Noted"]);
  });

  test("truncates by grapheme, not code unit", () => {
    const title = "👩‍👩‍👧".repeat(501);
    const record = buildDocumentRecord(makePost({ title }), PUBLICATION_URI);
    expect(record.title).toBe("👩‍👩‍👧".repeat(500));
  });

  test("takes the path from Ghost's permalink", () => {
    const record = buildDocumentRecord(makePost({ url: `${GHOST}/2026/12/issue-99/` }), PUBLICATION_URI);
    expect(record.path).toBe("/2026/12/issue-99/");
  });

  test("refuses a post that isn't on the site", () => {
    expect(() => buildDocumentRecord(makePost({ url: "https://citationneeded.news/issue-99/" }), PUBLICATION_URI)).toThrow(
      "isn't on"
    );
  });

  test("requires the publication URI", () => {
    expect(() => buildDocumentRecord(makePost(), undefined)).toThrow("standardSitePublicationUri");
  });
});

describe("record comparison", () => {
  test("merging keeps fields this module doesn't manage", () => {
    const existing = { ...buildDocumentRecord(makePost(), PUBLICATION_URI), bskyPostRef: { uri: "at://x", cid: CID } };
    const built = buildDocumentRecord(makePost({ title: "New title", custom_excerpt: null, excerpt: "" }), PUBLICATION_URI);
    const merged = mergeDocumentRecord(existing, built);
    expect(merged.bskyPostRef).toEqual(existing.bskyPostRef);
    expect(merged.title).toBe("New title");
    expect(merged).not.toHaveProperty("description");
  });

  test("a change only to updatedAt isn't a change", () => {
    const a = buildDocumentRecord(makePost(), PUBLICATION_URI);
    const b = buildDocumentRecord(makePost({ updated_at: "2027-01-01T00:00:00.000Z" }), PUBLICATION_URI);
    expect(sameContent(a, b)).toBe(true);
    expect(sameContent(a, { ...b, title: "x" })).toBe(false);
  });
});

// --- sync -----------------------------------------------------------------------------------------

describe("syncPost", () => {
  test("published post without a record: creates one and writes the tag", async () => {
    const post = makePost();
    const created = [];
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockCreateRecord(created);
    mockGetPost(post);
    mockEditPost(post, edits);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "created", uri: DOC_URI });
    expect(created).toEqual([
      {
        repo: TEST_DID,
        collection: "site.standard.document",
        record: buildDocumentRecord(post, PUBLICATION_URI),
      },
    ]);
    expect(created[0]).not.toHaveProperty("rkey");
    expect(edits).toEqual([
      {
        updated_at: post.updated_at,
        codeinjection_head: `${OTHER_CONTENT}\n${makeDocumentLinkTag(DOC_URI)}`,
      },
    ]);
  });

  test("tag present and nothing changed: no writes at all (loop guard)", async () => {
    const post = makePost({ codeinjection_head: `${OTHER_CONTENT}\n${makeDocumentLinkTag(DOC_URI)}` });
    const existing = buildDocumentRecord(makePost({ updated_at: "2026-12-15T14:00:00.000Z" }), PUBLICATION_URI);
    mockLogin();
    mockGetPost(post);
    mockGetRecord(existing);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "unchanged" });
  });

  test("tag present and content changed: updates the record, keeping unmanaged fields", async () => {
    const post = makePost({ title: "Corrected title", codeinjection_head: makeDocumentLinkTag(DOC_URI) });
    const bskyPostRef = { uri: `at://${TEST_DID}/app.bsky.feed.post/3lpost`, cid: CID };
    const existing = { ...buildDocumentRecord(makePost(), PUBLICATION_URI), bskyPostRef };
    const puts = [];
    mockLogin();
    mockGetPost(post);
    mockGetRecord(existing);
    mockPutRecord(puts);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "updated", uri: DOC_URI });
    expect(puts).toHaveLength(1);
    expect(puts[0].rkey).toBe(RKEY);
    expect(puts[0].record).toEqual({ ...buildDocumentRecord(post, PUBLICATION_URI), bskyPostRef });
  });

  test("tag points at a record that no longer exists: creates a new one and replaces the tag", async () => {
    const oldTag = makeDocumentLinkTag(DOC_URI);
    const newUri = `at://${TEST_DID}/site.standard.document/3lnewnewnew2a`;
    const post = makePost({ codeinjection_head: `${OTHER_CONTENT}\n${oldTag}` });
    const created = [];
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockRecordNotFound();
    mockCreateRecord(created, { uri: newUri });
    mockGetPost(post);
    mockEditPost(post, edits);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "created", uri: newUri });
    expect(edits[0].codeinjection_head).toBe(`${OTHER_CONTENT}\n${makeDocumentLinkTag(newUri)}`);
  });

  test("tag pointing at someone else's repo is not touched, and gets replaced with our own", async () => {
    const foreignTag = makeDocumentLinkTag(`at://did:plc:someoneelse/site.standard.document/${RKEY}`);
    const post = makePost({ codeinjection_head: foreignTag });
    const created = [];
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockCreateRecord(created);
    mockGetPost(post);
    mockEditPost(post, edits);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "created", uri: DOC_URI });
    expect(edits[0].codeinjection_head).toBe(makeDocumentLinkTag(DOC_URI));
  });

  test("unpublished post: deletes the record and removes only the tag", async () => {
    const post = makePost({ status: "draft", codeinjection_head: `${OTHER_CONTENT}\n${makeDocumentLinkTag(DOC_URI)}` });
    const deletes = [];
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockDeleteRecord(deletes);
    mockGetPost(post);
    mockEditPost(post, edits);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "deleted" });
    expect(deletes).toEqual([{ repo: TEST_DID, collection: "site.standard.document", rkey: RKEY }]);
    expect(edits[0].codeinjection_head).toBe(OTHER_CONTENT);
  });

  test("unpublished post that never had a record: nothing to do", async () => {
    const post = makePost({ status: "draft" });
    mockGetPost(post);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "none" });
  });

  test("members-only post never gets a record", async () => {
    const post = makePost({ visibility: "paid" });
    mockGetPost(post);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "none" });
  });

  test("deleted post: deletes the record named in the last known code injection", async () => {
    const deletes = [];
    mockLogin();
    mockPostNotFound("gone");
    mockDeleteRecord(deletes);

    await expect(
      syncPost("gone", { lastKnownCodeinjectionHead: makeDocumentLinkTag(DOC_URI) })
    ).resolves.toEqual({ action: "deleted" });
    expect(deletes[0].rkey).toBe(RKEY);
  });

  test("code injection write collides with another save: re-fetches and retries", async () => {
    const post = makePost();
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockCreateRecord([]);
    mockGetPost(post);
    ghost()
      .put(POST_PATH(post.id))
      .reply(409, { errors: [{ message: "Saving failed!", type: "UpdateCollisionError" }] });
    const updated = makePost({ updated_at: "2026-12-15T14:05:30.000Z", codeinjection_head: "<meta new>" });
    mockGetPost(updated);
    mockEditPost(updated, edits);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "created", uri: DOC_URI });
    expect(edits).toEqual([
      { updated_at: updated.updated_at, codeinjection_head: `<meta new>\n${makeDocumentLinkTag(DOC_URI)}` },
    ]);
  });

  test("code injection write fails: the new record is deleted so a retry doesn't orphan it", async () => {
    const post = makePost();
    const deletes = [];
    mockLogin();
    mockGetPost(post);
    mockCreateRecord([]);
    mockGetPost(post);
    ghost()
      .put(POST_PATH(post.id))
      .reply(500, { errors: [{ message: "Internal error", type: "InternalServerError" }] });
    mockDeleteRecord(deletes);

    await expect(syncPost(post.id)).rejects.toThrow("Internal error");
    expect(deletes[0].rkey).toBe(RKEY);
  });

  test("logs in again when the session can't be refreshed", async () => {
    const post = makePost({ codeinjection_head: makeDocumentLinkTag(DOC_URI) });
    const existing = buildDocumentRecord(post, PUBLICATION_URI);
    mockLogin();
    mockGetPost(post);
    pds()
      .get("/xrpc/com.atproto.repo.getRecord")
      .query(true)
      .reply(400, { error: "ExpiredToken", message: "Token has expired" });
    pds()
      .post("/xrpc/com.atproto.server.refreshSession")
      .reply(400, { error: "ExpiredToken", message: "Token has been revoked" });
    mockLogin();
    mockGetRecord(existing);

    await expect(syncPost(post.id)).resolves.toEqual({ action: "unchanged" });
  });
});

// --- webhook route --------------------------------------------------------------------------------

describe("POST /api/ghostPost", () => {
  test("rejects unsigned requests", async () => {
    const resp = await request(app).post("/api/ghostPost").set("Content-Type", "application/json").send("{}");
    expect(resp.statusCode).toBe(403);
  });

  test("rejects payloads without a post", async () => {
    const resp = await sendWebhook({ page: { current: { id: "x" } } });
    expect(resp.statusCode).toBe(400);
  });

  test("post.published: replies 200 and creates the record", async () => {
    const post = makePost();
    const edits = [];
    mockLogin();
    mockGetPost(post);
    mockCreateRecord([]);
    mockGetPost(post);
    mockEditPost(post, edits);

    const resp = await sendWebhook({ post: { current: { ...post, html: "<p>…</p>" }, previous: {} } });
    expect(resp.statusCode).toBe(200);
    await postSyncQueue.onIdle();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(edits[0].codeinjection_head).toContain(DOC_URI);
  });

  test("post.deleted: uses previous.codeinjection_head", async () => {
    const post = makePost({ codeinjection_head: makeDocumentLinkTag(DOC_URI) });
    const deletes = [];
    mockLogin();
    mockPostNotFound(post.id);
    mockDeleteRecord(deletes);

    const resp = await sendWebhook({ post: { current: {}, previous: post } });
    expect(resp.statusCode).toBe(200);
    await postSyncQueue.onIdle();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(deletes[0].rkey).toBe(RKEY);
  });

  test("failures are logged, not thrown", async () => {
    const post = makePost();
    ghost().get(POST_PATH(post.id)).query(true).reply(500, { errors: [{ message: "Ghost is down", type: "InternalServerError" }] });

    const resp = await sendWebhook({ post: { current: post, previous: {} } });
    expect(resp.statusCode).toBe(200);
    await postSyncQueue.onIdle();
    expect(errorSpy).toHaveBeenCalledWith(expect.objectContaining({ message: "Failed to sync post to standard.site" }));
  });
});
