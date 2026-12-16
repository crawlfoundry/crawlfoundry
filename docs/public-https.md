# Approve a public HTTPS audit of your own site

[Deutsch](de/https-freigabe.md) · [Operator guide](installation.md) · [Isolated network](https-egress.md)

> **Normal crawls need no approval.** Since [ADR 0008](adr/0008-site-crawl.md) every member with write access starts a crawl of the workspace website with **Site Audit → New crawl**, up to 5,000 pages. This guide covers the optional owner proof, which shows **Owner confirmed**, and scheduled audit series only. Operators enable the crawl service as described in [Site crawl service](https-egress.md#site-crawl-service).

The public audit starts disabled. A local HTML import remains available before, during and after approval. Keep the public service disconnected until you have tested its [network restrictions](https-egress.md) independently. The operator command records consent and returns a profile. It creates no network and fetches no pages.

## Choose an ownership check

1. Sign in as the installation operator. You must also own the organization with full access. The job price must be zero.
2. Add your own site as an HTML import workspace. Open **Site Audit → Set up HTTPS**. Check the organization, workspace and exact hostname. The host must differ from the installation host.
3. Use a verification file if you can publish a file at the root of your site. This path works without Google, analytics, a CMS account or an external data subscription.
4. To use Google instead, [connect Google Search Console](installation.md#google-search-console) with your own account. Select the property for the exact hostname, either `sc-domain:<hostname>` or `https://<hostname>/`. The service checks for `siteOwner` on this specific property each time. A parent domain, a path prefix, another member's shared account, an analytics script or a saved report is insufficient.

## Approve one origin

Use the IDs from the setup dialog. Set `HTTPS_ORIGIN` to the canonical lowercase HTTPS origin of that site without a trailing slash, path, port or query. Use the ASCII form of internationalized domain names. Confirm only a site you own and are authorized to audit. Choose one method for each approval.

### Verification file

Set `PRIVATE_DIR` to an existing private directory for this approval. The command creates a single file there and never overwrites a previous one.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --verification-directory "$PRIVATE_DIR" --confirm
```

Publish only `crawl-foundry-verification.txt` at the site's root. Serve it at `/crawl-foundry-verification.txt` with status 200 and `Content-Type: text/plain`, without redirects, compression, authentication or caching. Allow the audited site and file in robots.txt. Keep the 64 lowercase hexadecimal characters unchanged. One trailing LF or CRLF is allowed. Only a hash is retained in the approval. If the file is lost, issue a new approval.

### Search Console

Omit the verification directory to select the connected Google account.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --confirm
```

### Enable the browser

Both commands print the browser profile. Keep the JSON private and save its `approvalId`. Set `CF_PUBLIC_HTTPS_PROFILE` to this JSON on the isolated browser and configure the separate [network policy](https-egress.md), including the public contact mailbox. Leave HTTP preview and [lab mode](https-lab.md) off. The signed-in operator sees **Audit site over HTTPS** once the worker confirms the matching browser.

By default approvals last 1 to 1440 minutes and every start requires confirmation. One host can have only one active approval across organizations. A renewal creates a new ID and requires both browser settings to be updated.

## Confirm each audit

Review the origin, verification file or property, expiry and page limit. Confirm ownership and access for this run and select **Start audit**. Before file verification, the isolated worker can request only robots.txt and the fixed file. Neither can redirect. The file is limited to 66 bytes and kept out of reports. A missing or mismatched file or loss of Google owner permission revokes the approval. A network failure blocks this start. Wait at least ten seconds before retrying a file check.

The server checks ownership again for every new run. Each check expires after one minute and can be used once by the initiating session. An admitted job has at most three minutes to use its proof. The worker rechecks local authority before each lookup and request, at lease renewal and before publication. Revoke locally as soon as ownership changes.

A single audit reads up to 5,000 HTML pages from the same origin. The form preselects 500. The progress shows checked and planned pages. A worker restart continues from the recorded pages without fetching them again. An operator can add [isolated JavaScript rendering](renderer.md) for up to ten pages per manually approved audit. Each host allows one active run and up to 100 public starts per UTC day across organizations, including interrupted attempts. Lower installation limits still apply. Existing HTML imports and their source labels stay separate.

### Limit a crawl

Open **Click depth and paths** for a single public audit or a new series with a page limit of at least two. The homepage is always checked at depth 0. Direct links and sitemap entries start at depth 1. Redirects do not increase depth. The page limit still applies.

For a blog, enter `/blog` under **Only pages under these paths**. Enter `/blog/archive` under **Skip these paths**. The crawler can check `/blog` and its descendants. It skips the archive and `/blogger`. Only links from eligible pages and the optional sitemap provide candidates. Entering a path does not request it.

- Enter up to 50 included and 100 excluded short public paths, one per line, without a domain, parameters or wildcards. Paths are case sensitive. Exclusions take precedence.
- Include rules apply to HTML pages and their redirects. Exclusions also cover scripts and sitemaps. Ownership and robots.txt checks still run.
- These limits apply to one job, including any HTML fallback. Confirm the scope again after each edit. The report marks coverage as partial and shows the click depth and rule counts. A series uses only the selection you make when you schedule it. Rechecks do not inherit any selection.

### Use available slots for sitemap URLs

For a single audit or a new series with a page limit of at least two you can opt in to sitemap discovery. It is off by default. When homepage links leave slots open, the gateway can read `/sitemap.xml` and at most two same-origin children of a [sitemap index](https://www.sitemaps.org/protocol.html). These files share a 12-second allowance inside the audit deadline. Only uncompressed UTF-8 XML up to 512 KiB per file is supported. Nested indexes, redirects, queries and other origins are excluded. Robots and access checks still apply.

The sitemap adds candidates to the same queue. It cannot raise your page limit or create links that were never observed. The homepage evidence shows the discovery result. The URL detail identifies pages discovered this way. An unusable sitemap leaves the verified HTML results available with partial coverage. A recheck of an existing task cannot switch on sitemap discovery. A series reads the sitemap only if you chose it when scheduling.

### Check resource status

For a single HTML audit with public approval you can select **Check resource status**. It is off by default. The preview shows up to eight additional file requests at €0. Confirm them together with ownership and access for this run.

The audit then requests the HTTP status of at most eight distinct local image, CSS and JavaScript paths per run. They come only from the up to four references per checked HTML page that the URL details already list. Each path must belong to the same origin and end in a static file extension. Paths that could contain credentials stay excluded. Path selection, exclusions and robots.txt apply as for pages, which can add robots.txt checks. Each path receives at most one extra GET request. The report reuses the measured page status if one exists for the same path. The connection closes after the response headers. Redirects are not followed and no request is repeated. File contents are neither stored nor checked. These requests share at most 12 seconds inside the audit deadline.

Series, JavaScript rendering, rechecks and audit profiles never use this option. Open **Performance → Images and resources** in the URL details to see the measured status. The HTTP code comes from the measured response. If no usable result is available, for example due to the request limit or a robots.txt rule, the report shows **Status not measurable**. Whether that file is reachable remains unknown. With this option off, no file status is shown. Older reports have no HTTP status for files. The option adds no findings and leaves all scores unchanged.

## HTTP status on the overview

**HTTP status of checked URLs** on the Site Audit overview groups the checked pages into 2xx, 3xx, 4xx, 5xx and **Not measured**. Each page counts once with its last HTTP response. Single redirect hops and files from the resource status check are not counted. Select 4xx or 5xx to open the page inventory with the matching filter.

## Schedule a limited series

Only choose a series for a site you will continue to own. Add one of the following options to the operator command for your chosen verification method. Set the duration with `--minutes`. Each approval expires at the fixed time printed in the profile.

| Operator option   | Minutes     | Audits |
| ----------------- | ----------- | ------ |
| `--repeat hourly` | 70–1440     | 2–7    |
| `--repeat daily`  | 1450–10080  | 2–7    |
| `--repeat weekly` | 10090–40320 | 2–4    |

1. For example, use `--repeat weekly --minutes 40320` for up to four weekly audits within 28 days. Keep the exact new profile, including `cadence`, and update the browser and network settings. The command alone schedules nothing.
2. Sign in as the same owner and operator. Open **Site Audit → Schedule HTTPS audits**. Select the first UTC minute and the number of runs. The last must be at least five minutes before expiry. All dates remain in UTC through daylight saving changes. Choose the **Page limit per audit** of up to 25 pages. You can also set **Click depth and paths** and the sitemap as described above. Saved audit profiles and settings from single audits are not used here. A series reads HTML without JavaScript rendering. The dialog shows the maximum pages per audit and for the whole series. Confirm the origin, page limit, paths, sitemap, verification method, frequency and dates in the same step. These settings apply to every audit and cannot be changed after saving. A series profile authorizes one schedule and cannot start individual audits or rechecks.
3. Keep the isolated browser, worker and server running. The schedule continues after sign-out without retaining your login session. Each slot checks current access, the original approval, ownership and available limits again. A new file check or a fresh Search Console owner check is required every time. Each audit reads no more pages than the saved page limit. Series created before these options keep their saved settings and run without path rules or sitemap. No money is reserved. Usage limits are reserved per accepted audit and settled through the ordinary audit process.
4. Open **HTTPS schedule** to review each date. After five minutes an unclaimed slot is marked missed. Failed checks, unavailable services or exhausted limits leave a gap. There is no catch-up or automatic extension. Invalid proof or loss of authority stops the series. **Stop schedule → Revoke** ends the approval, including pending checks. Cancelling one job leaves later slots in place. To change the dates or restart a stopped series, issue a new approval.

## When an audit stops early

The audit history shows how each run ended. A partial report is possible only for a confirmed single audit or series slot that reads HTML without JavaScript rendering. Rechecks never produce one. During such a run the service saves the checked pages after the first page, after every fifth page and at the page limit.

- If the worker shuts down, reaches its time limit or its process is lost, the run can end as **Stopped · partial report**. The report holds only the pages saved at the last save point. Pages checked later are missing and there are no findings for other pages. Compared with a complete run it counts as different coverage.
- Without a saved state, or when access, ownership proof or approval no longer holds, the run ends as failed or blocked without a report.
- If you cancel the job or revoke the approval, no partial report appears, even when pages were already saved.

A partial report belongs to the original job. Nothing is fetched again and an earlier request is never continued. Saved states are removed when the job ends. To check the site again, start a new audit at the top of Site Audit or wait for the next series slot. Verify ownership and confirm the start as usual. A new audit never starts automatically.

## Profiles, alerts and audit rules

**Audit profiles** save the page limit, paths, sitemap discovery and rendering for later single audits of the same site. Managers can keep up to five profiles with unique names of up to 60 characters. A profile only fills in the form for a single audit and never the series form. It holds no proof or consent and cannot start, schedule or recheck an audit. A rendering profile works only while the operator has rendering enabled. If someone else saved changes first, reopen the dialog and review the current values.

**Audit alerts** appear only in the app. Nothing is sent by email or to other services. Managers choose the audience (managers, members with write access or all site members), triggers and an optional separate rule for scheduled audits. Triggers are failed, blocked or unresolved runs, cancellations, partial results, missed or denied schedule slots, and a finding count of 1 to 10,000 per audit, counting errors only or errors and warnings. Alerts are evaluated when read, so rule changes also apply to past audits. The list shows up to 20 alerts from the latest 100 finished runs.

**Rule set 4** checks canonical targets, language alternates and return links using pages measured in the same run. Targets that were not fetched remain unverified. Checks also cover redirect chains of two or more hops, meta refresh and short main content. The audit compares titles, descriptions, H1 headings and main text for duplicates only on indexable pages that do not name a different canonical URL. Duplicate main text requires at least 100 words. The short content finding requires a declared main area with fewer than 50 words on an indexable page. An empty main area that a script may fill is excluded.

The URL details show up to four paths per evidence group. Paths that could contain credentials are left out. A file such as `key-visual.png` can still count toward the image total even when its path is hidden. Missing dimensions stay unknown.

Comparisons stay conservative. Earlier runs keep their original rule version and never receive new findings. Between versions 2, 3 and 4 only unchanged rules are compared. New rules against an older run, a different source, domain, coverage or page limit show as not comparable. Relational findings are also not comparable when the path selection or sitemap choice differs.

Select two audits in the history and open **Structured data in both crawls**. The share of pages with JSON-LD uses measured pages as its denominator. Unchecked pages appear separately. Select a value to inspect the URLs for that crawl. This comparison uses saved measurements. The site may contain different pages at each date. For path restrictions, imports or different measurement conditions, you can inspect both snapshots without a calculated change.

## Find pages with few internal links

In the report, open **Links** and select **Click depth**. Under **Internal link strength**, choose **Only one referring page** or **No link from content**. Select the referring page count to inspect incoming links. Select the URL to see its shortest observed click path. If a page relies on menu links alone, consider linking to it from a related article.

Each other checked page counts once, even if it links to the same destination from both the menu and the main content. Self-links do not count. The filter for sitemap URLs without incoming links requires a complete audit with sitemap data and no path or depth restrictions. It excludes the entry page. Check for links from pages outside the audit before making a change.

### Find relevant source pages

Open **Links → Suggest source pages** in the URL detail for a weakly linked subpage. On request, the audit loads the latest complete page inventory and looks for pages with related terms that do not already link to this target. Open a suggestion to check the context on that page. Suggestions never change your website.

The view explains when it cannot make suggestions, including partial reports, restricted crawl scope, unsuitable titles, incomplete link evidence or more than 20 groups of incoming links.

### Review link texts and internal authority

**Most common internal link texts** in **Links** covers every entry of the current filter, not only the visible table page. It lists the ten most frequent texts with their occurrences, source pages and target pages. Further distinct texts, unknown texts and empty link texts are counted separately. Only links between checked URLs count. The summary uses the saved links and fetches nothing. Check whether frequent texts describe their target clearly.

**Click depth** and the page detail also show internal authority. Sort by highest or lowest first. The value from 0 to 100 is a percentile within the link graph of this audit. Values near 0 belong to the least linked pages and values near 100 to the most linked pages. Content links count more than menu and footer links. Only checked indexable HTML pages count. The value is not a search engine metric and ignores links from outside the audit. A partial run shows a sample. A low value is a reason to check whether relevant editorial pages link to this page. With too few pages or links no value appears.

## Compare performance by URL group

Open **Performance** in Site Audit. With your own visitor analytics connected, **Performance by URL group** groups the pages from the saved traffic report. This view is independent of the crawl and of HTTPS approval. It is a sample. Only public paths with visits among the first 100 page entries count. Pages further down the report are missing.

Choose **Group by**.

- **Directory** uses the first directory. `/blog/news` and `/blog/tips` belong to `/blog/`. The homepage and pages without a directory form their own groups.
- **URL pattern** combines paths with the same depth and the same fixed directories. Years, numbers and IDs become placeholders such as `{year}`, `{number}` and `{ID}`. The last part of a deeper path becomes `{slug}`. `/blog/2024/review` and `/blog/2023/tips` share one pattern. `/blog/tips` has its own.

Both groupings read the URL only. They cannot tell which CMS template a page uses. Each group shows how many URLs have a P75, how many are rated good, needs improvement or poor, and the lowest and highest P75. There is no group average. Each URL counts once with its own measured P75. Select a group to see its URLs and filter them by status.

Grouping uses saved measurements and sends no new request. **Reload saved measurements** only reloads stored values. URLs without stored data show **No saved page metrics**. If you may update the source, you can select **Fetch page metrics** for one URL at a time. URLs without a P75 remain unrated.

## Stop access

Open the public audit dialog and select **Revoke HTTPS approval**, then **Revoke**. The operator can also revoke the exact ID locally.

```sh
node dist/cf.mjs revoke-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Stop the isolated browser, remove both public variables and restore the disconnected service. A request already in flight may finish. Later requests and publication require current approval. Published reports retain their original source under normal access rules.

Remove the published verification file when approval ends. Removing a file alone does not interrupt an active run. After expiry, revocation, a restore or a membership change, issue a new approval. Changes to the Google connection or module configuration also invalidate Google approvals. Queued work cannot inherit a replacement. A stale browser profile cannot renew a grant.
