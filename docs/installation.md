# Operate a local installation

[Deutsch](de/betrieb.md) · [Development and sample modes](../README.md)

## Local ranking maps

Online installs default to [OpenFreeMap](https://openfreemap.org/quick_start/), with no account. Opening the map requests public tiles for the visible area. The tile service sees the IP address and area. Search terms, rankings and result URLs stay in the application. Offline installs and restores start with the background disabled. Markers, history, tables and CSV work without a map service. Changing services never orders a ranking measurement.

Run `node cf.mjs maps --home DIR < map-profile.json` with one of the following profiles. This restarts the web service if running. Reload open tabs afterwards.

- `{"provider":"openfreemap"}` selects public map tiles.
- `{"provider":"off"}` disables external map requests.
- `{"provider":"google","browserKey":"BROWSER_KEY","maximumUsd":"PRICE"}` uses the [Maps Static API](https://developers.google.com/maps/documentation/maps-static/usage-and-billing). Replace both placeholders. Enter the verified maximum USD cost per image as a quoted positive decimal. This amount is for display. Set quotas at the provider and review prices when your rate changes.

Use a separate public [browser key restricted to your website and the Maps Static API](https://developers.google.com/maps/api-security-best-practices). The user must confirm each new image. Google receives the center, zoom, image dimensions, IP address and site origin. The operator pays. There are no automatic retries or provider switches. This adapter uses unsigned URLs. Leave Google disabled if your project requires [signed requests](https://developers.google.com/maps/documentation/maps-static/digital-signature). Never supply a server key or URL signing secret.

Standalone app containers accept `CF_MAP_PROVIDER`, `CF_MAP_BROWSER_KEY` and `CF_MAP_MAX_USD`. Only Google requires the last two values. Managed installations generate their environment from the profile.

## Optional DataForSEO account

Use the [SEO purchasing guide](market-supplier.md) for private account setup, permissions, USD tariffs and receipt recovery. Enabling this service does not place an order. Restoring an installation requires configuring its account separately.

## Start and stop

This source build targets Linux amd64 with Docker Compose, Node.js 24.15.0 and `tar`. The local build sends the complete archive to Docker so files with the same size and timestamp also update. Use a private parent directory and a new installation directory. The controller checks local images against the pinned versions and builds the application, worker and isolated fetch service. Initial package installation and missing base images require network access. Use `--offline` when the required images are already available.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
node dist/cf.mjs install --home "$HOME/crawl/instance" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Open the exact origin. The console displays a single-use ticket valid for 15 minutes. Keep it private. Issue a replacement with `code --home DIR`. Use `stop --home DIR` and `start --home DIR` on the same controller. The seven default services are Caddy, the application, PostgreSQL, the worker, the mail worker, the fetch service and Valkey. With an existing HTTPS endpoint, select `--mode nginx`, use the public HTTPS origin and include the generated `nginx-location.conf` in the matching server. Only the local application port is published. Test sessions, live updates and upload size after a proxy change.

On Windows, run `deploy/start.ps1 -CheckOnly` to check Docker Desktop and Linux amd64. Use `deploy/start.ps1` to start the local installation and open the browser after the health check. Use `deploy/stop.ps1` to stop it. Keep port 3100 free. Hardware virtualization must be enabled.

## Optional Docker services

For read-only repository checks, the separate [Firecracker test profile](repository-read.md#start-and-stop-the-profile) requires a dedicated Linux host and explicit approval to start.

The base installation runs seven containers with Caddy or six behind an existing Nginx proxy. Internal analytics adds one Umami container and a separate database on the existing PostgreSQL server. Connecting an external instance adds no containers. [Autocomplete](autocomplete.md) adds a dedicated worker. Both options start off and can be changed independently.

If an optional service fails its startup check, the app starts without that connection. Review `status`, correct the fault and repeat `start`. The selection is retained. Changed service definitions block startup for review. After a restore, explicitly enable each service again.

## Email delivery

Email delivery stays off until the installation operator configures an SMTP server under **Settings → Operator**. Only the operator account can read, change, test or remove these settings. Passwords are encrypted with the derived `mail` secret and never returned to the browser.

In Docker, the dedicated `mail` service runs `CF_TASK=mail` on the internal database network and its own outbound `mail-outbound` network with only `worker` and the derived `mail` secret mounted. In local development (`corepack pnpm dev:local`), the mail worker starts alongside the application. Enter a public SMTP host, port, `STARTTLS` or `TLS`, optional credentials and sender address, save, and use **Send test email** to verify delivery to the operator address. Use **Remove SMTP settings** to disable email delivery again.

**Report a problem** in the top bar sends a bug report or help request by email to the address in `CF_SUPPORT_ADDRESS` of the application service, for example `support@your-domain.example`. Without it the report goes to the email address of the installation operator's account. The installation sends the report itself once the SMTP settings above are saved. Until then **Report a problem** opens the report in the person's mail program, addressed to the same address, with page, workspace and recent errors. Without an operator account with an address the dialog explains whom to contact. The report carries the type, the description, the sender's name and email (also as reply-to), organization, workspace, current page path, time, the installation's version and the last three errors with code and reference, never sessions, keys, cookies or inputs. Each person can send ten reports per hour. To send through Resend, enter `smtp.resend.com`, port 465 with `TLS` or 587 with `STARTTLS`, the user name `resend` and an API key as password, and a sender on a domain verified in Resend.

## Google Search Console

In **Overview → Google Search**, connect an account with read access and confirm a matching property. An exact domain property is preselected when available. Choose **Data source** to refresh, change access or opt into daily retrieval. A refresh requests one calendar month through the last available day and a preceding window of equal length. The header offers 7 days and 1, 2, 3, 6, 12 or 16 months. Choose a window and request missing breakdowns explicitly. Reopening a saved result or switching dates does not request new external data. For long windows the report shows the earliest available date. After an account change, wait for the first successful refresh before requesting details. Daily data can have gaps. Google may omit queries. Each window is bounded to 5,000 queries, 5,000 pages and 2,500 query/page combinations. A missing section or a reached limit is shown in the report. Sitemaps can be requested separately, even before search results arrive. The separate request updates the current view only. URL inspections are saved only on request.

For the local developer process, prefer a web client registered for `http://127.0.0.1:3101/api/v1/google/callback` and a private `google.json` with `clientId`, `clientSecret` and `testing` in the developer directory. If an existing client uses an HTTPS localhost callback, the alternative `google-local.json` holds the paths `env`, `cert`, `key` and a boolean `testing`. The environment file supplies `GOOGLE_SEARCH_CONSOLE_CLIENT_ID`, `GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET` and `GOOGLE_SEARCH_CONSOLE_REDIRECT_URI`. Use a trusted certificate for localhost and a free port above 1023. The developer process listens on loopback only during sign-in, closing after the last response or ten minutes without a new sign-in. Keep these files private and outside the checkout. Restart after configuration changes. The standard file takes precedence.

## Optional website analytics in Docker

After setting up the owner, leave the installation running. Use the matching controller to add Umami 3.5.1 on the private database network. The controller creates a separate database and a restricted login, then restarts the app. Keep the Umami port private. Only the installation's HTTPS origin needs to be reachable by visitors.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

By default the controller downloads a missing image. For offline use, load the verified Linux amd64 image with `docker load -i "$UMAMI_ARCHIVE"` first and append `--offline` to the `tracking` command. The controller checks the image against [the pinned identity](../deploy/templates/images.json).

Look for `tracking.state` set to `enabled`, `tracking.authenticated` set to `true` and `services.umami` set to `healthy`. A missing or unverified backup still causes exit code 2. In the website's visitor view, select **Crawl Foundry Tracking**, install the generated snippet with consent handling and verify a page view after consent.

Use `node dist/cf.mjs tracking --home "$HOME/crawl/instance" --disable` to stop collection. Encrypted backups still include both databases. Updates preserve the profile. A restore leaves collection off. After reconciliation and `resume`, enable the profile explicitly, reconnect each website and replace its snippet. See [internal analytics](../deploy/templates/tracking.md) and [external connections](../deploy/templates/providers.md) for the separate controls.

## Visitors and site verification

Open **Overview → Visitors**. The first four metrics and daily chart use the saved report. Select a metric or the visits figure to switch the chart. The date selector changes the trend only. The tables keep the saved report period. Umami reports can include up to 500 entries per dimension on self-hosted servers. Live readings refresh every 30 seconds in the visible tab, pause after five minutes of inactivity and require refresh permission. The initial saved reading uses UTC. Live “today” starts at local midnight.

Use **Data source → Check script** or **Site Audit** to check the public HTTPS homepage. A matching script, site ID, host and verification attribute confirm this installation at check time. Existing linked sites can add the separate audit attribute to the same script. Keep the original attribute and use only one collector. A Search Console check requires owner access to a matching domain or the HTTPS root property. Neither check grants workspace access or changes indexing.

For a persistent developer installation, an operator can supply a pre-existing Umami session via standard input to `node tools/developer-link.ts`. Pass a JSON object with `workspaceId`, `domain`, `id` (Umami website ID), `address` (HTTPS API origin without /api), `scriptOrigin` and `token`. Use a restricted account and a private input stream. Restart the developer server and select the linked site in Visitors. The encrypted binding belongs to this installation. Each workspace has at most one binding. The first stays in `umami.enc`, further ones get their own file under `umami/`. For another site on the same instance, pass only `workspaceId`, `domain` and `id` and add `--like <workspace ID>` to reuse the connection of an existing binding. A binding only serves its own workspace and domain. The tool refuses overwrites. An expired session needs renewal by the operator.

## Audit your own HTTPS site

The [public HTTPS approval guide](public-https.md) covers verification by file or Search Console, operator consent, expiry and revocation. Keep the [isolated browser network](https-egress.md) disconnected until verified. The [synthetic HTTPS lab](https-lab.md) is a separate option. To inspect JavaScript-generated content, [build and enable the local Chromium service](renderer.md).

## Check static files over isolated HTTP

The web uploader checks files directly. For a separate HTTP test the operator can mount a public HTML export in an isolated preview network. Use a reserved .test or .example hostname. Supply the actual owner address and organization ID shown in Settings. Both `site` and `erase` require the installation operator to be the active owner of that organization with full access and a zero job price. Transferring an organization leaves the operator account unchanged.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --origin http://preview.test --directory "$HOME/public-html" --email "$OWNER_EMAIL" --organization "$ORG_ID"
```

The scoped HTTP worker checks the allowed origin, paths, name resolution, redirects and robots policy. It never uses public DNS. Replace the static content and repeat the check using the same workspace to compare results. This private preview measures static content on the isolated network.

## Read the evidence

The local `reader` and `grant` commands require the installation operator to own the target organization with full access. A different owner can authorize clients directly in the web interface after signing in.

In Settings, open Access, select MCP or REST and confirm the site and client. Save the key once in the client's protected credential store. Send `Authorization: Bearer <key>` and `X-Crawl-Client: <client>` to the exact resource shown. For MCP, the initialization client name must also match. Keys start with `cfk_` and stay valid until revoked. You can choose an end date of 30 days, 90 days or one year. The access list shows the rights and the last use of each key. Revoke it from the same list. Removing the owner role or the membership revokes all keys of that person. Each person can hold up to 20 live keys per website. Each key may send up to 300 requests per minute. Revoking a grant prevents future reads. Copies already held by the client stay there.

For REST, start with `GET /api/v1/workspaces/{workspaceId}/context`. Read `/audits/{auditId}/details`, `/audits/{auditId}/urls`, `/audits/{auditId}/findings` and `/work-packages/{packageId}` below that workspace. A 410 response means the run details expired. A retained work package can still carry a baseline and the latest comparison. A null HTTP status identifies an unmeasured file. For Streamable HTTP use `/mcp`, discover the available tools and pass the same workspace ID explicitly. Never include a key in a URL.

Only a newly confirmed key can also [read imported rankings and backlinks](market-reader.md). This permission includes imports for other domains in the selected workspace.

You can separately [share daily search and visitor metrics, counts of answers citing the site and content review counts](measurement-reader.md). Each permission is off by default and covers saved data only.

## Inspect service status

Only the installation operator can open **Operator**. The page checks the server every 15 seconds while visible. A service needs a positive signal within the past 45 seconds. The live feed, job worker, fetch service and isolated HTTP access are separate signals. A failed refresh hides the previous status until a new request succeeds.

Backup status uses the same rules as the CLI. A failure after the last verification takes priority. An archive older than 24 hours needs replacing even if recently verified. The verification time records a successful test and may precede the latest archive. After recovery, the source archive date and the time of approval remain visible separately. Make and verify a fresh backup. A local development checkpoint does not provide a backup on a separate system.

## Preview a signed update

Use the [signed update channel](update-policy.md) to check GitHub Releases, one HTTPS mirror or a local directory, then install a specific verified offer. Manual installation is the default. Notifications, automatic patches and automatic compatible feature updates each require explicit opt-in.

Use your **current trusted controller**. Keep the unpacked target in a separate private directory. Set `CF_RELEASE_PUBLIC_KEY` to an independently obtained key and `CF_RELEASE_EVIDENCE` to the [target release evidence](../CONTRIBUTING.md). Set `NEW_DIST` to the target's `dist` directory.

```sh
node dist/cf.mjs check-update --home "$HOME/crawl/instance" --package "$NEW_DIST"
```

The controller checks local files and queries the installed service for database and backup status. It never runs the target, downloads images, creates a backup or starts an update. `compatible` covers the signed upgrade path, PostgreSQL image, base service files, installation disk space, schema and outstanding work. `unknown` and `blocked` return exit code 2. Follow `next` and check again. The manual update still checks optional services, images and archive storage and verifies a fresh encrypted backup. This preview cannot detect withdrawn releases.

### Prepare a candidate for an upgrade test

Release authors can add `deploy/templates/release-notes.json` before building. Supply the matching `version`, a `published` date (YYYY-MM-DD) and `en` and `de` objects each containing `features` and `steps` as arrays of plain text. Without this file the report shows `notes: null`.

For `corepack pnpm package`, set `CF_PREDECESSOR_DIST` to the earlier signed release's unpacked `dist`, `CF_PREDECESSOR_EVIDENCE` to its evidence directory and `CF_RELEASE_PUBLIC_KEY` to the independently trusted public key. Keep all three outside the build output. This selects one earlier web client for compatibility testing. The build verifies the signed package and requires the same migration history in the same order, allowing additions only. With both predecessor variables unset, local installation tests use the synthetic predecessor `0.0.0`, which the preview rejects.

Test the actual upgrade with both proxies before signing. Keep the same inputs for `corepack pnpm test:release`, with `CF_RELEASE_EVIDENCE` pointing to the **new** release's signed evidence for that exact predecessor. Packaging alone does not establish compatibility.

## Back up, update and recover

Protect the installation and the separate recovery key under the sibling `recovery` directory. Use a separate owner-only archive directory. A snapshot writes an encrypted archive and restores a temporary copy to verify it. Set `ARCHIVE` to the saved file. Before updating with the new controller, set `NEW_ARCHIVE` to an unused path outside the installation. Keep the prior controller and its package.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

Status exits with 2 when attention is needed. Compare the last backup and its verification. Keep a separate copy of the key away from archives. The source package includes systemd examples in `deploy/templates`.

Stop the original instance and restore into a new directory. Prior sessions, grants and memberships remain disabled. Check `candidates` for the archived account ID, operator status and prior owner roles. Confirm later role changes, deletions, revocations and outstanding effects before using `--reconciled`. Include one `--receipt HASH` per later package erasure. Supply a fresh password from a private file.

In the usual single-person installation the operator also owns the selected organization. The controller checks both roles against the stopped source before retiring it.

```sh
node dist/cf.mjs restore --home "$HOME/crawl/recovered" --archive "$ARCHIVE" --key "$RECOVERY_KEY" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs candidates --home "$HOME/crawl/recovered" --email "$OPERATOR_EMAIL"
node dist/cf.mjs resume --home "$HOME/crawl/recovered" --from "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

A new epoch and a new password protect the recovered instance. Restore does not count as a fresh backup. Create and verify a new snapshot immediately. Reauthorize only the people and clients that still require access.

### Different owners or multiple organizations

Before retiring the source, `--from` checks that every archived organization has a current owner whose local account is in the archive. If an owner registered later, restart the original installation and take a new backup. A definite refusal due to changed roles also allows the source to restart. If the handoff was interrupted, repeat `resume` with the same source and destination. Keep the retirement marker in place.

If someone else owns the organization, omit `--organization` from `resume`. This restores only the installation operator. Authorize each remaining organization separately, using its current owner’s email address. A password `reset` works only for an account already approved for sign-in. Retain the private record `recovery-roles.json` and its verification key `secrets/recovery-roles` in the recovered installation. The controller checks both files before approving another organization.

```sh
node dist/cf.mjs recover-organization --home "$HOME/crawl/recovered" --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

Use `--new-password` and private input only for the first approval of an account whose password is still disabled. For someone already approved, omit the flag and input. The password stays the same and the owner signs in again. Missing accounts, disputed ownership and organizations with active members cannot be assigned this way.

If the source is lost, independently confirm each role using current records outside the archive. Replace `--from DIR` with `--source-lost --verified-operator ACCOUNT_ID`. For each organization selected during `resume` or `recover-organization`, add `--verified-owner ORGANIZATION_ID:ACCOUNT_ID`. Compare those IDs with the archived account. An archived role or an erasure receipt alone cannot establish current ownership. Leave any unverified account or organization locked.
