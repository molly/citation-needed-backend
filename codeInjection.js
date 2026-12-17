// Helpers for the <link rel="site.standard.document"> tag stored in a Ghost post's codeinjection_head.
// The tag is both the Standard.site verification for the document and the only record of which AT
// Protocol record belongs to the post, so these helpers must never touch any other content.

const DOCUMENT_LINK_REL = "site.standard.document";

const LINK_TAG_RE = /<link\b[^>]*>/gi;
const REL_RE = /\brel\s*=\s*(["'])\s*site\.standard\.document\s*\1/i;
const HREF_RE = /\bhref\s*=\s*(["'])(.*?)\1/i;

const escapeAttribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const unescapeAttribute = (value) => value.replace(/&quot;/g, '"').replace(/&amp;/g, "&");

const makeDocumentLinkTag = (uri) => `<link rel="${DOCUMENT_LINK_REL}" href="${escapeAttribute(uri)}">`;

// All site.standard.document link tags in the head, in order, as { index, length, href }
function findDocumentLinkTags(head) {
  if (!head) {
    return [];
  }
  const tags = [];
  for (const match of head.matchAll(LINK_TAG_RE)) {
    if (REL_RE.test(match[0])) {
      const hrefMatch = HREF_RE.exec(match[0]);
      tags.push({
        index: match.index,
        length: match[0].length,
        href: hrefMatch ? unescapeAttribute(hrefMatch[2].trim()) : null,
      });
    }
  }
  return tags;
}

// The AT-URI from the post's document link tag, or null if there isn't one
function findDocumentUri(head) {
  const [tag] = findDocumentLinkTags(head);
  return tag ? tag.href : null;
}

// Removes one tag from the string, plus the line break that setDocumentLink would have added for it,
// so that adding and then removing the tag gives back the original content exactly.
function cutTag(head, { index, length }) {
  const before = head.slice(0, index);
  const after = head.slice(index + length);
  if (after === "" && before.endsWith("\n")) {
    return before.slice(0, -1);
  }
  if (before === "" && after.startsWith("\n")) {
    return after.slice(1);
  }
  if (before.endsWith("\n") && after.startsWith("\n")) {
    return before + after.slice(1);
  }
  return before + after;
}

// Ghost stores an empty code injection field as null
const normalizeEmpty = (head) => (head === "" ? null : head);

// Returns codeinjection_head with exactly one document link tag pointing at uri. An existing tag is
// replaced in place; otherwise the tag is appended on its own line. Everything else is left untouched.
function setDocumentLink(head, uri) {
  const tags = findDocumentLinkTags(head);
  const newTag = makeDocumentLinkTag(uri);
  if (tags.length === 0) {
    return head ? `${head}\n${newTag}` : newTag;
  }
  if (tags.length === 1 && tags[0].href === uri) {
    return head;
  }
  // Remove any duplicates from last to first so earlier indexes stay valid, then replace the first
  let result = head;
  for (const tag of tags.slice(1).reverse()) {
    result = cutTag(result, tag);
  }
  const [first] = tags;
  return result.slice(0, first.index) + newTag + result.slice(first.index + first.length);
}

// Returns codeinjection_head with any document link tags removed and everything else untouched
function removeDocumentLink(head) {
  const tags = findDocumentLinkTags(head);
  if (tags.length === 0) {
    return head;
  }
  let result = head;
  for (const tag of tags.reverse()) {
    result = cutTag(result, tag);
  }
  return normalizeEmpty(result);
}

module.exports = { findDocumentUri, setDocumentLink, removeDocumentLink, makeDocumentLinkTag };
