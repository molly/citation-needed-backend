const { findDocumentUri, setDocumentLink, removeDocumentLink, makeDocumentLinkTag } = require("../codeInjection");

const URI = "at://did:plc:testmolly/site.standard.document/3lxyzabc2222a";
const OTHER_URI = "at://did:plc:testmolly/site.standard.document/3lolderrkey2a";
const TAG = makeDocumentLinkTag(URI);
const OTHER_CONTENT = '<script async src="https://example.com/x.js"></script>\n<meta name="foo" content="bar">';

describe("findDocumentUri", () => {
  test("empty field", () => {
    expect(findDocumentUri(null)).toBeNull();
    expect(findDocumentUri("")).toBeNull();
  });

  test("other content only", () => {
    expect(findDocumentUri(OTHER_CONTENT)).toBeNull();
  });

  test("finds the tag among other content", () => {
    expect(findDocumentUri(`${OTHER_CONTENT}\n${TAG}`)).toBe(URI);
  });

  test("tolerates hand-written variations", () => {
    expect(findDocumentUri(`<LINK href='${URI}' rel='site.standard.document' />`)).toBe(URI);
  });

  test("ignores other link rels", () => {
    expect(findDocumentUri(`<link rel="site.standard.publication" href="${URI}">`)).toBeNull();
  });
});

describe("setDocumentLink", () => {
  test("empty field", () => {
    expect(setDocumentLink(null, URI)).toBe(TAG);
    expect(setDocumentLink("", URI)).toBe(TAG);
  });

  test("appends after existing content without changing it", () => {
    expect(setDocumentLink(OTHER_CONTENT, URI)).toBe(`${OTHER_CONTENT}\n${TAG}`);
  });

  test("tag already present is left exactly as it is", () => {
    const head = `${OTHER_CONTENT}\n<link href="${URI}" rel="site.standard.document" />`;
    expect(setDocumentLink(head, URI)).toBe(head);
  });

  test("tag with a different URI is replaced in place", () => {
    const head = `<meta a>\n${makeDocumentLinkTag(OTHER_URI)}\n<meta b>`;
    expect(setDocumentLink(head, URI)).toBe(`<meta a>\n${TAG}\n<meta b>`);
  });

  test("duplicate tags are collapsed into one", () => {
    const head = `<meta a>\n${makeDocumentLinkTag(OTHER_URI)}\n<meta b>\n${TAG}`;
    expect(setDocumentLink(head, URI)).toBe(`<meta a>\n${TAG}\n<meta b>`);
  });
});

describe("removeDocumentLink", () => {
  test("empty field", () => {
    expect(removeDocumentLink(null)).toBeNull();
    expect(removeDocumentLink("")).toBe("");
  });

  test("no tag leaves content untouched", () => {
    expect(removeDocumentLink(OTHER_CONTENT)).toBe(OTHER_CONTENT);
  });

  test("tag only leaves the field empty", () => {
    expect(removeDocumentLink(TAG)).toBeNull();
  });

  test("removes the tag from the middle of other content", () => {
    expect(removeDocumentLink(`<meta a>\n${TAG}\n<meta b>`)).toBe("<meta a>\n<meta b>");
  });

  test.each([
    ["null", null],
    ["empty string", ""],
    ["content", OTHER_CONTENT],
    ["content ending in a newline", `${OTHER_CONTENT}\n`],
    ["content ending in blank lines", `${OTHER_CONTENT}\n\n`],
    ["content with Windows line endings", "<meta a>\r\n<meta b>\r\n"],
  ])("set then remove round-trips byte-for-byte: %s", (_, head) => {
    const expected = head === "" ? null : head;
    expect(removeDocumentLink(setDocumentLink(head, URI))).toBe(expected);
  });
});
