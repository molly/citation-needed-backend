const GhostAdminAPI = require("@tryghost/admin-api");
const { ghostAdminApi } = require("./config");

// Canonical site origin: citationneeded.news redirects here. Used for the Admin API (so writes
// aren't sent through a redirect) and as the standard.site publication URL.
const SITE_URL = "https://www.citationneeded.news";

const adminApi = new GhostAdminAPI({
  url: SITE_URL,
  version: "v5.75",
  key: ghostAdminApi,
});

module.exports = { adminApi, SITE_URL };
