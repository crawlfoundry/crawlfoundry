# Public websites, limits and your own approval

Every member with write access starts a crawl of the workspace website with **Site Audit → New crawl**, up to 5,000 pages. No approval is needed for that. This page is for operators. It explains how the fetch service behaves and how you approve larger or repeated audits of a site you own.

## Network of the fetch service

New online self-hosted installations enable crawls without a contact. Updates preserve your choice. Offline installations and restores start with crawls off. [Manage crawls](installation.md#crawl-public-websites) with `crawler --disable` or `crawler --enable` for the whole installation.

The user agent starts with an Android or desktop browser and identifies the crawler as `CrawlFoundry/0.1`. Without a contact it says `user-requested site audit`. Both devices follow the `CrawlFoundry` rules in robots.txt.

To publish a monitored mailbox to visited websites, use `crawler --contact ADDRESS`. This also enables crawls. To remove the address, use `crawler --enable`. Your login address is never added automatically.

The fetch service uses a separate network without IPv6. HTTPS always checks the certificate and hostname and requires TLS 1.2 or later.

- Targets: every DNS answer must be public. A single private or reserved address blocks the whole name. The service connects only to a checked IPv4 address. It checks each redirect again and follows up to five on the same origin.
- Pace: up to three connections per website and three to five requests per second. A slower server, a crawl delay in robots.txt or the responses 429 and 503 slow the crawl down or pause it.
- Opt-out: `User-agent: CrawlFoundry` with `Disallow: /` in robots.txt excludes a website.
- Size: HTML up to 8 MiB per page, 30 seconds per request. Sitemaps up to 50 MiB per file, also compressed with gzip, and up to 500 files from an index. Reading sitemaps takes at most five minutes.
- Time: five minutes plus three seconds per page. 5,000 pages get 4 hours and 15 minutes.
- Process: the service runs without root rights, keeps no Linux capabilities and checks its restrictions at startup and before every connection. It has no credentials and no access to the database.

A website can share the same public IP address as your installation. The default crawler does not block this address automatically. Block private, link-local and metadata addresses for `crawl-egress` in the host firewall. Block access to the installation there too. If the IP is shared, use the reverse proxy to deny crawler traffic to the installation by hostname. The installer leaves your firewall unchanged.

## Approve a site you own

Run `crawler --disable` before `approve-public-https` or `approve-https-lab`. Only one fetch profile can run at a time.

An approval is optional. It is required for [crawls of more than 5,000 pages](#check-5001-to-10000-pages-in-self-hosting) and for [a limited series](#schedule-a-limited-series). The public audit with approval uses a separate, isolated browser on a dedicated Linux host. Keep it disconnected until you have [checked the network](#isolate-the-network-for-an-approved-site).

1. Sign in as the installation operator. You must also own the organization with full access. The job price must be zero.
2. Create a workspace for your site and open **Site Audit → Set up HTTPS**. Check the organization, workspace and exact hostname. It must differ from the hostname of the installation.
3. Choose the proof. A verification file works without any other account. For Google, connect Search Console with your own account and select the property of the exact hostname, `sc-domain:<hostname>` or `https://<hostname>/`. The service checks for owner rights on this property each time. A parent domain, a path prefix or another member's shared account is insufficient.

Use the IDs from the setup dialog. Set `HTTPS_ORIGIN` to the lowercase HTTPS origin without a trailing slash, path, port or query. Use the ASCII form of internationalized domain names.

### Verification file

Set `PRIVATE_DIR` to an existing private directory. The command creates a single file there and never overwrites a previous one.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --verification-directory "$PRIVATE_DIR" --confirm
```

Publish `crawl-foundry-verification.txt` at the root of the site with status 200 and `Content-Type: text/plain`, without redirects, compression, sign-in or caching. Keep the 64 characters unchanged and allow the file in robots.txt. If the file is lost, issue a new approval.

### Search Console

Omit `--verification-directory` to use the connected Google account.

### Enable the browser

Both variants print the browser profile. Keep the JSON private and save its `approvalId`. Set `CF_PUBLIC_HTTPS_PROFILE` to this JSON on the isolated browser and configure `CF_PUBLIC_HTTPS_NETWORK` as described below. The signed-in operator sees **Audit site over HTTPS** once the worker confirms the matching browser.

An approval lasts 1 to 1440 minutes. Each host can have one active approval across all organizations. A renewal creates a new ID and requires both settings to be updated.

## Confirm each audit

Review the origin, the proof, the expiry and the page limit. Confirm ownership and access and select **Start audit**. The server checks ownership again for every run. A missing or changed file or lost owner rights at Google revoke the approval. A network failure only blocks this start. Wait at least ten seconds before you retry.

Each host allows one active run and up to 100 public starts per UTC day, including interrupted attempts. After a worker restart the audit continues from the saved pages. [JavaScript rendering](renderer.md) covers up to 50 pages of an approved audit.

- **Click depth and paths** limits an audit. **Only pages under these paths** takes up to 50 entries, **Skip these paths** up to 100, one per line without domain, parameters or wildcards. Exclusions take precedence. `/blog` includes everything below it but not `/blogger`.
- The sitemap is off by default. It adds addresses within the page limit and never raises it.
- **Check resource status** requests the HTTP status of up to 500 images, style sheets and scripts within ten minutes. The check is on by default for new HTML audits and new series. For a single audit with JavaScript or a recheck, the file check is unavailable. Existing series keep their approved scope. HTTP 401, 403, 429 and 503 leave the file unchecked. Other error responses produce a finding. A reported transfer size over 1 MB produces a warning. If there is no usable answer, the report shows **Status not measurable**.

### Check 5,001 to 10,000 pages in self-hosting

Only the installation operator who owns the organization can approve this single run for a site they own. The job price must be zero and compute billing must be disabled. Update the server, workers and clients together first.

1. Issue a new [verification file](#verification-file) and add `--max-pages 10000` to the command. Choose an approval long enough for the run, for example `--minutes 720`. Omit `--repeat`. Replace the file on the website and update both browser settings.
2. With the operator session, send a confirmed request to `POST /api/v1/workspaces/{workspaceId}/sources/public-https/start`. Use the current `origin`, `approvalId` and `version`, `confirmed: true`, an integer `pageLimit` from 5001 to 10000 and either `rendering: "off"` or `rendering: "all"`. Omit `render`, `packageId`, `urls` and `assets`.
3. At 10,000 pages the crawl budget is 8 hours and 25 minutes. Rendering has its own limit of 50 minutes. Check `pagesChecked` for the actual coverage. A fully rendered result requires `render.state` of `complete`, `render.rendered` equal to `pagesChecked` and zero failures and skips.

### Schedule a limited series

Regular crawls repeat with **Automate** in Site Audit. A series with proof of ownership needs its own approval. Add one of these options to the command.

| Option            | Minutes        | Audits |
| ----------------- | -------------- | ------ |
| `--repeat hourly` | 70 to 1440     | 2 to 7 |
| `--repeat daily`  | 1450 to 10080  | 2 to 7 |
| `--repeat weekly` | 10090 to 40320 | 2 to 4 |

Transfer the new profile to the browser and open **Site Audit → Schedule audits**. Choose the first date in UTC, the number of dates and the **Page limit per audit** of up to 25 pages. The last date must be at least five minutes before expiry. The settings cannot be changed after saving. A series reads HTML without JavaScript.

Every date checks access, approval and ownership again. A missed date expires after five minutes and is not repeated. **HTTPS schedule** lists the dates. **Stop schedule** and then **Revoke** ends the approval.

## Isolate the network for an approved site

The controller creates no outbound network for this profile. Prepare the boundary yourself and keep the profile off if any point is missing.

1. Keep the image, the unprivileged user, the read-only filesystem, the resource limits, seccomp, the dropped capabilities and `no-new-privileges` of the package. Run one browser process. The only shared mount is the worker socket at `/srv/crawl/bridge`.
2. Use a dedicated network namespace with one IPv4 address besides loopback and direct `/32` routes to the resolver and the approved addresses only. No default, LAN or external IPv6 route is allowed.
3. Deny everything else outside the browser. Permit DNS to the chosen resolver on port 53 and TLS to the reviewed addresses on port 443. Enforce this after address translation too.
4. Test with controlled peers before use and after every change: changed or mixed DNS answers, foreign redirects, metadata addresses, IPv4 addresses embedded in IPv6 and embedded resources must not reach a protected target.

Set `CF_PUBLIC_HTTPS_NETWORK` on the browser to this JSON object. Replace every placeholder.

```json
{
  "approvalId": "<same UUID as in the profile>",
  "contact": "<public mailbox on the approved hostname>",
  "nameserver": "<fixed public IPv4 resolver>",
  "destinations": ["<reviewed public website IPv4>", "<reviewed website IPv6 if present>"],
  "own": ["<browser IPv4>", "<installation and egress public addresses>"]
}
```

List all reviewed addresses of the website, up to 16 with at least one IPv4 address. `own` holds all addresses of the installation, up to 64 with at least one public address. A new address of the website needs a new review.

## Stop access

Open the dialog of the public audit and choose **Revoke approval**, then **Revoke**. The operator can also revoke the ID on the server.

```sh
node dist/cf.mjs revoke-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Stop the isolated browser, remove both variables and the published file. A request already in flight may finish. Published reports keep their source. After expiry, revocation, a restore or a change of membership you need a new approval.

## Test static files without the internet

The upload in the app checks files directly. Before using `site`, turn off public website crawls with `crawler --disable`. To test over HTTP, the operator can mount a public HTML export in an isolated preview network. Use a hostname under `.test` or `.example`.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --origin http://preview.test \
  --directory "$HOME/public-html" --email "$OWNER_EMAIL" --organization "$ORG_ID"
```

The operator must be the active owner of the organization with full access, and the job price must be zero.

After `site`, remove the preview before enabling public crawls again. Your HTML files and workspace stay in place.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --disable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --enable
```
