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

`page_details` answers briefly. `sections` loads one part in full, such as `["links_in"]`. Queries, visits, keywords and rankings need the right to read their own area. Without it, `missing` names the reason `no_right`. Bought values appear only where the agreement with the data supplier covers connected programs, otherwise the reason is `not_shared`.

`audit_overview` names up to three pages for each finding under `fixFirst` and `worse`. `audit_pages` shows `clicks`, `clicksBefore` and `impressions` of 30 days when you ask for them in `fields`, and `minClicks` keeps only pages with that many clicks. Both need Search Console and the right to read it.

The rights in the area Audit also cover the [loading times of real Chrome users](site-audit.md#real-loading-times-of-chrome-users) with `chrome_speed`, the [comparison of pages with competitors](site-audit.md#compare-pages-with-competitors) and [reports to search engines](index-now.md) with `index_now`.

## Start a crawl

First `audit_preview`, then `audit_start`. The answer names a `runId`, with which `audit_overview` and `view: progress` show whether it waits, runs or is done. A finished run names its `auditId`. Send a `requestId` of your own, so a repeated request does not start a second crawl. After a fix, `recheck` checks only the pages concerned. The result is a small audit of its own.

`startIn` in the preview says how to go on:

- `here`: The crawl is free. `audit_start` starts it.
- `purchase`: The crawl costs something at your provider. The preview holds items, highest price and a `previewId`. `purchases_confirm` buys and starts it, within [the budget](mcp.md#budget-and-purchases) or after your approval. This needs the right `buy` for the site audit.
- `app`: The connection may not start or buy it. You start the crawl in the app.

If `ready` is false, `notReady` says why: `no_address` means the website has no public address, `crawler_offline` that the operator of the installation has to start the crawler.

A task made from a finding holds the reason, the evidence and when it is done, for example the broken address and the pages that link to it.

`audit_start` never starts a crawl that costs money. It answers `conflict` with the reason `needs_purchase`. A free first audit that your provider offers is started in the app.

## REST paths

All paths are below `/api/v1/sites/{siteId}`. `{auditId}` is the ID of an audit, its number in the app or `latest`.

| Path                                                                                                 | Content                                                   |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `GET /audits`, `/audits/{auditId}`, `/audits/{auditId}/overview`                                     | Runs, one run, health score with reasons                  |
| `GET /audits/{auditId}/statistics`, `…/performance`, `…/performance/pages`, `…/performance/devices`  | Key figures and loading times                             |
| `GET /audits/trends`                                                                                 | Course over all runs                                      |
| `GET /audits/{auditId}/findings`, `…/findings/{rule}`                                                | Findings and their pages                                  |
| `GET /audits/{auditId}/pages`, `…/pages/by-url`, `…/pages/{pageId}`                                  | Pages, one page by its address or ID                      |
| `GET …/pages/{pageId}/links`, `…/resources`, `…/history`                                             | Links, files and history of a page                        |
| `GET /audits/{auditId}/tree`, `…/structured-data`                                                    | Folders and structured data                               |
| `GET /audits/{auditId}/links`, `…/links/summary`, `…/anchors`, `…/repeated`, `…/depth`, `…/external` | Links from every angle                                    |
| `GET /audits/compare`, `…/findings`, `…/pages`, `…/links`                                            | Comparison of two runs                                    |
| `POST /audits/preview`, `POST /audits/runs`                                                          | Preview and start                                         |
| `POST /audits/{auditId}/rechecks/preview`, `POST /audits/{auditId}/rechecks`                         | Preview and start of a recheck                            |
| `POST /audits/imports`                                                                               | Check up to 25 HTML files, 1 MB at most                   |
| `GET /audits/{runId}/progress`, `POST /audits/{runId}/cancel`                                        | Progress and stopping                                     |
| `GET /audits/{auditId}/log`, `…/timeline`                                                            | Requested addresses and their course                      |
| `GET` and `PATCH /audit-settings`, `/audit-alerts`                                                   | Settings and alerts                                       |
| `GET` and `POST /audit-profiles`, `PATCH` and `DELETE /audit-profiles/{profileId}`                   | Crawl profiles, five at most                              |
| `GET` and `POST /audit-exceptions`, `GET`, `PATCH` and `DELETE /audit-exceptions/{exceptionId}`      | Accepted findings                                         |
| `POST /audit-exceptions/{exceptionId}/restore`                                                       | Take an exception out of the trash                        |
| `GET` and `POST /site-comparison`                                                                    | Newest comparison of pages with competitors, or start one |
| `DELETE /site-comparison/{comparisonId}`, `POST /site-comparison/{comparisonId}/restore`             | Take a comparison to the trash and back                   |
| `GET /audits/{auditId}/export`                                                                       | Findings, pages or links as CSV, Excel or JSON            |

Without a website: `GET /api/v1/audit-rules`, `/api/v1/audit-rules/{rule}` and `GET /api/v1/organizations/{organizationId}/audits`.
