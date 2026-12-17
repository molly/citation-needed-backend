// A post as returned by the Ghost Admin API with formats=plaintext&include=tags
const makePost = (overrides = {}) => ({
  id: "6750c0ffee0000000000abcd",
  uuid: "3f0c6a2e-8b1d-4c3e-9f7a-1a2b3c4d5e6f",
  title: "Issue 99 – “Crypto’s” big week 🚀",
  slug: "issue-99",
  status: "published",
  visibility: "public",
  plaintext: "Hello — world.\n\nSecond paragraph.",
  custom_excerpt: "A week of nonsense, summarized.",
  excerpt: "Hello — world. Second paragraph.",
  codeinjection_head: '<meta name="existing" content="keep me">',
  feature_image: "https://www.citationneeded.news/content/images/2026/12/example.png",
  published_at: "2026-12-15T14:00:00.000Z",
  updated_at: "2026-12-15T14:05:12.000Z",
  created_at: "2026-12-14T09:00:00.000Z",
  url: "https://www.citationneeded.news/issue-99/",
  tags: [
    { id: "t1", name: "Crypto recaps", slug: "crypto-recaps", visibility: "public" },
    { id: "t2", name: "#internal", slug: "hash-internal", visibility: "internal" },
  ],
  ...overrides,
});

module.exports = { makePost };
