# Web suggestions in keyword research

[Deutsch](de/autocomplete.md) · [Local development](../README.md) · [Self-hosting](installation.md)

Autocomplete is off by default. Choose one source for the installation. Only people with write access to the site and access to the Keywords module can request suggestions.

Once a source is configured, the seed field of [keyword discovery](keyword-discovery.md) shows suggestions while you type. After a short pause and from three characters on, the browser asks the Crawl Foundry server. The server sends the phrase, country and language to the source. The browser never contacts Google, and the outbound request carries no user, organization or site. A discovery run asks the source for its expansions in the same way. In the keyword list, **Get suggestions** still asks only after you review the search term, country, language and destination.

The operator can also choose the source under **Settings → Instance → Providers** ([Providers](providers.md)). A saved setting takes precedence over the file below and applies after the next restart.

## Local development

Stop the persistent app with `corepack pnpm dev:stop` if it is running. Put a private `autocomplete.json` in the developer data directory, beside the `postgres` folder. On Windows this is `%LOCALAPPDATA%\CrawlFoundry\developer`. On other systems use `~/.local/share/CrawlFoundry/developer`.

For web suggestions without a gateway, use this complete file.

```json
{ "direct": "google-web" }
```

Run `corepack pnpm dev:local`. To turn autocomplete off, move the file out of that directory and restart. An unchanged local configuration keeps its cache across restarts. A different source, gateway address or token uses a separate cache.

## Self-hosting

The optional `suggestions` service uses the existing worker image. It needs no separate browser or private gateway server. Enable direct suggestions only if you intend to send confirmed search terms, language and country to Google.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
```

Check for `healthy` in `services.suggestions`. Worker health does not prove that the source responded. Run `node dist/cf.mjs autocomplete --home DIR --disable` to turn off suggestions alone. This preserves Google credentials, the active market catalogue and website analytics. Disable an existing gateway explicitly before selecting direct suggestions. A change starts a new cache.

For a custom gateway, use the [complete provider configuration](../deploy/templates/providers.md). The `providers` command replaces the current selection. Include every source you want to keep.

## What goes out

- **Direct web search** sends a single HTTPS GET to `suggestqueries.google.com/complete/search` with the phrase, country and language. The request URL contains the search term. Keep URLs out of outbound logs. This mode uses no account, cookies, browser or gateway. The source may decline requests or change its response format.
- **Gateway** supports additional search types. Replace the direct object with `address` and `token`. Use a public HTTPS origin for self-hosting. Local development also accepts a path and loopback HTTP on `127.0.0.1`. The worker posts `query`, `locale`, `country` and `vertical` as JSON to `/v1/suggest` with bearer authentication. Do not mix gateway fields with `direct`.

Keyword discovery keeps suggestions in an installation-wide cache for seven days. The key is a hash of source, phrase, country and language, without user or site. A repeated phrase is answered from that cache without a request. Uncached lookups while typing are limited to 30 per person and minute. A run asks at most 400 phrases, at four per second.

Suggestions in the keyword list are private to the user, site and current access grant. The cache lasts up to 30 days. **Refresh suggestions** asks for new results. New requests and refreshes share the limits of 20 per user and 60 per organization per minute, with up to eight pending at once per organization. A valid empty list means no matches. On failure, wait 20 seconds before retrying. The worker never redirects, automatically resends a failed lookup or switches sources. Previously saved keywords remain available.
