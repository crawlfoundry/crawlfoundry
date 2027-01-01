# Site audit through MCP and API

A [connected program](mcp.md) explains the findings of the [site audit](site-audit.md), compares two runs, starts a new crawl and shows everything about one page at once. It changes nothing on your website.

Reading costs nothing. Crawls are free too, unless your provider charges for them.

## Ask like this

- "Why did my health score fall?"
- "Which pages lost clicks and have new errors?"
- "Which page is linked too deeply and still gets impressions?"

## Tools

| Tool                  | What it does                                                                                                                                                                                      | Right   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `page_details`        | Everything about one page: findings with their fix, links, queries, index, visits, behavior, keywords and rankings                                                                                | `read`  |
| `audit_overview`      | Health score with reasons, key figures, loading times, trends, runs, progress and settings. `compare`, `compare_findings`, `compare_pages` and `compare_links` show what changed between two runs | `read`  |
| `audit_findings`      | Findings by severity, the pages of a rule and accepted findings                                                                                                                                   | `read`  |
| `audit_pages`         | Filter pages, folders, structured data and lab values                                                                                                                                             | `read`  |
| `audit_links`         | Internal links, anchor texts, click depth and external links with their status                                                                                                                    | `read`  |
| `audit_preview`       | Size and highest price of a crawl before it starts                                                                                                                                                | `read`  |
| `audit_start`         | Starts a crawl or checks single pages again. `chrome_speed` fetches the loading times of real Chrome users, `competitor_pages` reads a few pages of the website and its competitors               | `run`   |
| `audit_settings_save` | Changes crawl settings, profiles, alerts and accepted findings                                                                                                                                    | `write` |

`page_details` shows errors before warnings and notices. `sections.findings.total` counts all findings, even when only the first five are shown. `sections` loads one part in full, such as `["links_in"]`. Queries, visits, keywords and rankings need the right to read their own area. Without it, `missing` names the reason `no_right`. Bought values appear only where the agreement with the data supplier covers connected programs, otherwise the reason is `not_shared`.

`audit_overview` names up to three pages for each finding under `fixFirst` and `worse`. `audit_pages` shows `clicks`, `clicksBefore` and `impressions` of 30 days when you ask for them in `fields`, and `minClicks` keeps only pages with that many clicks. Both need Search Console and the right to read it.

Use `audit_pages` with `view: priorities` or `GET /api/v1/sites/{siteId}/audits/{auditId}/priorities` for [What matters first](site-audit.md#what-matters-first). Use `latest` for the latest run. `kind`, such as `kind: index`, returns all pages of one finding instead of a few examples. `audit_links` with `view: depth` and `folder` reads the click depth of one folder. Without Search Console read access, clicks and impressions are null and indexing risks and competing duplicates are omitted.

The rights in the area Audit also cover the [loading times of real Chrome users](site-audit.md#real-loading-times-of-chrome-users) with `chrome_speed`, the [comparison of pages with competitors](site-audit.md#compare-pages-with-competitors) and [reports to search engines](index-now.md) with `index_now`.

## Start a crawl

A new website crawl checks up to 500 local files by default. To skip this check, set `assets: false` in the crawl request. See [Site Audit](site-audit.md) for how incomplete checks affect comparisons.

Call `audit_preview` first. Check `startIn` before starting the crawl. For a free start, send your own `requestId` to `audit_start`. Reuse it if you retry. The start returns a `runId`. Pass it to `audit_overview` with `view: progress` to check status and get the `auditId` when the crawl finishes. To check affected pages after a fix, use `action: recheck`. This creates a separate audit.

`startIn` in the preview says how to go on:

- `here`: The crawl is free. `audit_start` starts it.
- `purchase`: The crawl costs something at your provider. The preview holds items, highest price and a `previewId`. `purchases_confirm` buys and starts it, within [the budget](mcp.md#budget-and-purchases) or after your approval. This needs the right `buy` for the site audit.
- `app`: The connection may not start or buy it. You start the crawl in the app.

If `ready` is false, `notReady` says why: `no_address` means the website has no public address, `crawler_offline` that the operator of the installation has to start the crawler.

A task made from a finding holds the reason, the evidence and when it is done, for example the broken address and the pages that link to it.

`audit_start` never starts a crawl that costs money. It answers `conflict` with the reason `needs_purchase`. A free first audit that your provider offers is started in the app.

Use `audit_organization_read` to compare the latest audits across websites. Use `audit_connection_read` with `view: rules` for the catalog or `rule` for one rule. For one website, `audit_site_read` offers `view: run`, `page_by_id`, `page_links`, `page_resources`, `page_history`, `exception` and `export`.

Use `audit_site_run` with `action: import` for HTML files or `cancel` to stop a crawl. With `audit_site_delete`, choose `action: profile_delete`, `exception_delete` or `site_comparison_delete`. Use `audit_site_write` with `action: exception_restore` or `site_comparison_restore` to undo the last two.

For scheduled public crawls, check `audit_site_read` with `view: public_status` (`GET /audits/public/status`). A person must already have approved the website. Use `audit_site_run` with `action: public_schedule` or `POST /audits/public/schedule` within that approval. Keep the same `requestId` when retrying.

Read performance settings with `audit_overview` and `view: lab`. Use `audit_settings_save` with `action: lab` and `labPages` to change them.

## Download the audit report

Use `GET /audits/{auditId}/export?format=markdown` or call `audit_site_read` with `view: export`, `auditId` and `format: markdown`. The default type is `findings`. Add `rule` for one finding. With `exports_create`, use `kind: audit.findings`, `format: markdown` and only `audit` and `rule` as filters.

Read access is enough. Create the report while page details are available. The file URL works for up to 24 hours for the signed-in person or the same REST key.

For `type=links`, source and target include the domain when the crawl visited subdomains.

## REST paths

Use `audit_pages` with `view: structured_data` to check structured data. To change an existing profile or exception, use `audit_settings_save` with `action: profile_change` and `profileId` or `action: exception_change` and `exceptionId`.

All paths are below `/api/v1/sites/{siteId}`. `{auditId}` is the ID of an audit, its number in the app or `latest`.

| Path                                                                                                 | Content                                                          |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `GET /audits`, `/audits/{auditId}`, `/audits/{auditId}/overview`                                     | Runs, one run, health score with reasons                         |
| `GET /audits/{auditId}/statistics`, `…/performance`, `…/performance/pages`, `…/performance/devices`  | Key figures and loading times                                    |
| `GET /audits/trends`                                                                                 | Course over all runs                                             |
| `GET /audits/{auditId}/findings`, `…/findings/{rule}`                                                | Findings and their pages                                         |
| `GET /audits/{auditId}/pages`, `…/pages/by-url`, `…/pages/{pageId}`                                  | Pages, one page by its address or ID                             |
| `GET …/pages/{pageId}/links`, `…/resources`, `…/history`                                             | Links, files and history of a page                               |
| `GET /audits/{auditId}/tree`, `…/structured-data`                                                    | Folders and structured data                                      |
| `GET /audits/{auditId}/links`, `…/links/summary`, `…/anchors`, `…/repeated`, `…/depth`, `…/external` | Links from every angle                                           |
| `GET /audits/compare`, `…/findings`, `…/pages`, `…/links`                                            | Comparison of two runs                                           |
| `POST /audits/preview`, `POST /audits/runs`                                                          | Preview and start                                                |
| `POST /audits/{auditId}/rechecks/preview`, `POST /audits/{auditId}/rechecks`                         | Preview and start of a recheck                                   |
| `POST /audits/imports`                                                                               | Up to 25 HTML files including `/`. The request must fit in 1 MiB |
| `GET /audits/{runId}/progress`, `POST /audits/{runId}/cancel`                                        | Progress and stopping                                            |
| `GET /audits/{auditId}/log`, `…/timeline`                                                            | Requested addresses and their course                             |
| `GET` and `PATCH /audit-settings`, `/audit-alerts`                                                   | Settings and alerts                                              |
| `GET` and `POST /audit-profiles`, `PATCH` and `DELETE /audit-profiles/{profileId}`                   | Crawl profiles, five at most                                     |
| `GET` and `POST /audit-exceptions`, `GET`, `PATCH` and `DELETE /audit-exceptions/{exceptionId}`      | Accepted findings                                                |
| `POST /audit-exceptions/{exceptionId}/restore`                                                       | Take an exception out of the trash                               |
| `GET` and `POST /site-comparison`                                                                    | Newest comparison of pages with competitors, or start one        |
| `DELETE /site-comparison/{comparisonId}`, `POST /site-comparison/{comparisonId}/restore`             | Take a comparison to the trash and back                          |
| `GET /audits/{auditId}/export`                                                                       | CSV, Excel or JSON lists and the Markdown report                 |

Without a website: `GET /api/v1/audit-rules`, `/api/v1/audit-rules/{rule}` and `GET /api/v1/organizations/{organizationId}/audits`.
