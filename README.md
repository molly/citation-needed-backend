# Citation Needed backend

Small app to power some functionality for [citationneeded.news](http://citationneeded.news/).

## Requirements

Node 22.12 or later, which can `require()` the ESM-only `@atproto/api`. Running the tests needs Node 24.9 or later: Jest only loads ESM dependencies natively there, with `--experimental-vm-modules` (`npm test` sets it).

Configuration lives in `config.js` (gitignored); see `config.example.js` for the keys.

## standard.site publishing

Every public, published post is mirrored as a [`site.standard.document`](https://standard.site/docs/lexicons/document/) record in the AT Protocol repo for `atprotoIdentifier`, under one `site.standard.publication` record for the whole site ([noted] posts included).

There's no database. Each post's record lives in the post's own code injection (Post settings → Code injection → Site header), as the verification tag Standard.site requires:

```html
<link rel="site.standard.document" href="at://did:plc:.../site.standard.document/<rkey>">
```

The service adds and removes only that tag and leaves anything else in the field alone. **Don't delete or edit the tag by hand.** If it's removed, the next edit creates a duplicate record.

Ghost post webhooks go to `POST /api/ghostPost`. For each one the service re-fetches the post and syncs it:

- public and published, no tag: creates a record and writes the tag
- public and published, tag present: updates the record if anything changed; otherwise does nothing (writing the tag fires another edit webhook, and this stops the loop)
- not published, or not public: deletes the record and removes the tag
- deleted: deletes the record named in the deleted post's code injection

Fields set on a record some other way (e.g. a future `bskyPostRef`) are kept when it's updated. `coverImage` is not set yet.

The service replies to Ghost before syncing, so failures are only logged (`logs/`) and Ghost doesn't retry them. The next edit to the post fixes it, or run `backfill.mjs`.

Writing the tag changes the post's `updated_at`. If the editor is still open after publishing, the next save there may fail with "someone else is editing this post"; reload the editor and save again.

### Setup

1. Create an app password for the Bluesky account (Settings → Privacy and security → App passwords). Set `atprotoService`, `atprotoIdentifier`, and `atprotoAppPassword` in `config.js`.
2. Run `node createPublication.mjs`. It creates the publication record and prints its AT-URI. The name, description and icon come from Ghost's settings; the icon is the publication icon (Settings → Design → Brand), which must be under 1MB and should be square, at least 256×256. The theme's accent color is Ghost's accent color (Settings → Design → Brand); the other theme colors are fixed in the script to match the site's light mode. It's safe to re-run: if the record already exists, it's updated in place. Put the printed URI in `config.js` as `standardSitePublicationUri`.
3. Add the verification file to the nginx server block for `www.citationneeded.news` (the script prints this with the real URI):
   ```nginx
   location = /.well-known/site.standard.publication {
       default_type text/plain;
       return 200 "at://did:plc:.../site.standard.publication/<rkey>";
   }
   ```
   Check that `https://www.citationneeded.news/.well-known/site.standard.publication` returns the URI.
4. Optionally, add a discovery hint for the publication in Ghost Admin → Settings → Code injection → Site header:
   ```html
   <link rel="site.standard.publication" href="at://did:plc:.../site.standard.publication/<rkey>">
   ```
5. Restart the service. In Ghost Admin → Settings → Integrations, open (or add) the custom integration whose webhook secret is `ghostWebhookSecret`, and add four webhooks, each with this service's public `/api/ghostPost` URL as the target (wherever nginx proxies `/api` to it):
   - Post published
   - Published post updated
   - Post unpublished
   - Post deleted
6. Run `node backfill.mjs --dry-run` to see what would be created, then `node backfill.mjs`. It skips posts that already have the tag, so it can be stopped and re-run. Don't edit posts while it runs.

### Checking

- The record: `https://pdsls.dev/at://<did>/site.standard.document/<rkey>`
- The tag is in the post page's `<head>`
- The publication: `https://www.citationneeded.news/.well-known/site.standard.publication`
