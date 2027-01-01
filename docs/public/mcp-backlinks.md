# Backlinks through MCP and API

When you turn a page in the app, the current backlinks stay visible until the next page arrives.

**Chances → Win back** shows losses as of the selected day. Missing domains in the competitor comparison are available only in the latest view. The **Own pages** export uses your search and sort order across all pages. If export is unavailable for a list, you can switch to another saved list in the supplier filter.

For `domains`, `links`, `anchors` and `pages`, use `at` with `backlinks_list` or the corresponding REST endpoint to read the last snapshot on or before that day. This also applies to exports. Use `span` to define which links and domains count as new, for example `7d` for seven days. The default is 90 days. Use `origin` and `allSources` only without `at` because your own sources show current data.

If a list for your website is incomplete, **Get the full list** opens a domain check. Choose up to 50,000 rows and review the maximum price. The check counts against your website’s budget. You can cancel for free before confirming. **Take over the data** copies the saved lists from the check to your website. Lost links stay with the check. The supplier may return fewer rows. If you close the dialog, you can find the result under earlier checks.

Select domains or individual links on your website and choose **Disavow file** under **More** if space is limited. Review the domains shown. Once export permission is verified, you get a text file with one line per domain. Even if you select a single link, the exclusion applies to the whole domain shown. Use this file only for a manual action by Google over unnatural links. Uploading it to Google replaces your previous list. Crawl Foundry uploads nothing.

A [connected program](mcp.md) reads who links to a domain, what came and went, and checks for free whether saved links still exist. It also reads link reports of the Search Console and takes over checks of other domains.

When you import Search Console files for the same date again, only the file types you send are replaced. A file that lists only your own domain leaves that date open for further imports. Restore a deleted import before adding files for that date.

In the app, Backlinks compares up to 5,000 pages from the saved search report for the selected period with known link targets. Only pages with clicks count. Where the list is incomplete, a page without a known backlink may still have links.

Starting a check from a domain row uses up to 100 links from that domain. You can create tasks for up to 20 lost domains at once. The remaining domains stay selected.

A missing link or domain only counts as lost if the later list is complete. Repeated entries across pages count once. Link strength uses only measured values. If none are available, the app shows a dash. For a shorter history, the app shows how many days the totals cover.

When importing Search Console links, use whole numbers from zero upwards. Leave unknown optional counts blank. Rows with invalid counts are skipped. Repeating the same page count for a host in one report does not increase its total.

## Ask like this

- "Which strong links did we lose this quarter, and do the others still stand?"
- "Which of our pages have links but answer with an error?"
- "Take the check of example.com over into this website."

## Tools

In the domain and page lists, `broken` counts broken links. The overview and the filter both include pages with reported broken links even when the status is unknown. Unknown counts are `null`. For a missing page on your site, `redirectTo` suggests a reachable page with a closely matching path from the latest audit. The host, including any subdomain, short folders and language tags such as `de-AT` must match. Ties give no suggestion. Without audit access, `missing` lists `items.redirectTo` with reason `no_right`. You can plan a redirect for a 404 or 410 response. For other errors, create a task to check the page.

| Tool                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                        | Right   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `backlinks_get`     | `summary` with figures and next steps, `history` and `composition` of the profile, `fetches`, `imports`, `verifications`, `domain_checks` and `domain_check` for earlier work, `second_source` for the links the second data provider knows                                                                                                                                                                                                         | `read`  |
| `backlinks_list`    | `domains`, `links`, `anchors`, `pages`, `changes`, `sources`, `unlinked` for pages without links, `fetched` for a saved list, `verified` for the result of a link check, `checked` for a domain check                                                                                                                                                                                                                                               | `read`  |
| `backlinks_save`    | `flag` marks linking domains as important or ignored, with a note. `import` reads an exported link report of the Search Console, the first call only counts. `check_adopt` copies the lists of a domain check into the website, `check_cancel` stops a running one. `lost_tasks` opens one task per lost domain in the Action Center, with the pages that linked. The same domain never gets a second one. This also needs the right to write there | `write` |
| `backlinks_verify`  | Checks in the background whether saved links still exist                                                                                                                                                                                                                                                                                                                                                                                            | `run`   |
| `backlinks_preview` | `data` shows what fresh link lists of a domain cost, `check` what the check of any domain with long lists costs, or more rows for one that is there. Buys nothing                                                                                                                                                                                                                                                                                   | `buy`   |

`ignored` changes nothing on the web. It only keeps a domain out of your profile and your gaps.

Every row of `backlinks_list` starts with its main fields, so an answer stays short. `fields` names the ones you want, for example `domain`, `spam` and `first`. `fields` with `all` sends every one. REST works the same way.

The profile of `backlinks_get` counts every link the data supplier knows. `backlinks_list` holds the saved rows, which can be fewer or come from several sources. If the numbers differ, `note` in the answer says what counts. Lost links name their source page and their target where both were saved. `changes` in the profile compares the same two lists as the view `changes` of `backlinks_list`, unless a daily series is saved, and names both days.

Use `backlinks_site_read` with `view: library` and `selection` (`POST /backlinks/library/search`). Save a free result with `backlinks_site_write` and `action: take_market` or `POST /backlinks/library`. Send the same `selection`, the chosen `reference`, `maximumCents: 0` and `confirmed: true`.

For a new check, `backlinks_get` with `view: check_terms` shows the payer and unit rates. Use `backlinks_preview` for the binding price.

## Packages and saved lists

Use `backlinks_get` with `view: packages` to see the date, status and price of each package. The oldest saved part gives the date. A package is `fresh` when all its parts are current, `never` when none are saved, `not_shared` when current lists are kept back from your connection and `stale` otherwise. `failure` names the reason if the newest order of a part failed.

- `overview` includes totals, daily changes and up to 24 monthly points.
- `links` includes referring domains, single links, the strongest link of each domain, anchor texts, target pages and lost links. Lists default to 1,000 rows within the installation limit. Single links are ordered by strength.
- `competition` covers monthly growth and link gaps for up to four confirmed competitors of your website.

For one ceiling, pass the selected names in `packages` to `backlinks_preview` with `action: data`. Current and pending lists cost nothing extra. Only confirm the preview after checking the price and budget.

The preview checks the total price of all selected lists even when you cannot see the remaining budget. If the total exceeds a limit, the entire order is blocked.

In `backlinks_list`, use `view: links` with `referrer` to page through one domain, with `anchor` for one exact link text or with `target` for one page. An empty `anchor` finds links without a text. Compare `reported` with `saved` in the reply's `referrer`. Lost links are separate from that live count. A missing list, an excerpt or a count mismatch explains the difference.

To get the links of one domain, pass `referrer` to `backlinks_preview` with `action: data`. It fetches up to 1,000 rows. `fetched` in the reply of `backlinks_list` then shows the date and size of that list and whether it is `partial`. It never replaces the full list.

`domains` and `links` also filter by authority (`authorityMin`, `authorityMax`), kind of link (`linkKind`) and place on the page (`place`). `groups` in the reply counts how many rows each further filter leaves. Every domain names in `target` and `targets` where its saved links point. If `savedLinks` is empty (`null`), its links were not fetched yet. For your own website `allSources` adds domains only Search Console or your visitors know, and `origin` shows those of one source.

Use `view: gaps` with `minRivals` and `authorityMin` for the same saved domains as in the competitor analysis.

## Buying

A preview lists every item with its price and what is already there for free. `purchases_confirm` buys exactly that within [the budget](mcp.md#budget-and-purchases) or asks you. Confirming twice never buys twice.

## Links from the second data provider

`second_source` shows the profile, links, domains, anchors and monthly figures from the second source. `part` chooses one list and `skip` continues it. `skipped` counts rows that arrived unreadable or twice. `alsoFirst` says that your main data already holds the same link. `inlinkRank` runs from 0 to 100 on a separate scale and cannot be compared with the rank of the main data. This data is bought in the app only.

For a file, use `GET /backlinks/export` or `backlinks_site_read` with `view: export`. Set `type` to `second_source` and `part` to `links`, `domains`, `anchors` or `history`. The original account must be approved for this connection’s API or MCP access. Each download checks the connection and that approval again, even in your browser. The file includes all saved pages matching `search`. Sort by `name`, `rank` (links), `links` (domains or anchors) or `first` (links or domains). Set `descending` to `false` for ascending order.

Each page of a backlink table has a `listId`. For the second source, pass that list’s `listId` to export the version you saw. If the list changes during export, reload it and retry after `conflict`.

## Results of a link check

| Result    | Meaning                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `present` | The link stands as saved                                                                                                                                           |
| `changed` | It has another target, another text or another follow attribute                                                                                                    |
| `gone`    | The page no longer has the link, or it no longer exists                                                                                                            |
| `unknown` | Nobody knows. With the reason `incomplete` the saved address lacks its part after the question mark, so the check may have seen another page. Look at it yourself. |

## Checks of other domains

Checks belong to the organization. A program sees those of the website it is connected to, and those of the organization that belong to its client. A check belongs to a client when you choose one before starting it, or as soon as it is taken over into one of its websites. All others stay invisible to programs.

Use `backlinks_site_read` with `view: export` or `export_domain_check` for files. Use `backlinks_site_write` with `action: flag_domain` to rate a domain. To delete a check or an import, use `backlinks_site_delete` with `action: delete_check`, `delete_domain_check` or `delete_import`. To restore it, use `backlinks_site_write` with `action: restore_check`, `restore_domain_check` or `restore_import`.

For a team price preview, use `backlinks_organization_buy`. It buys nothing. Use `backlinks_organization_read` with `view: organization_domain_checks`, `organization_domain_check` or `organization_domain_check_rows`. Use `backlinks_organization_write` with `action: organization_cancel_domain_check` or `organization_restore_domain_check`. Use `backlinks_organization_delete` to delete a check.

## REST paths

Paths are below `/api/v1/sites/{siteId}`. You can also list, read, stop, delete and restore checks under `/api/v1/organizations/{organizationId}/domain-checks`. For `POST /domain-checks/previews` under the organization, send `websiteId` when several websites are available. Read rates, adopt lists and export files under the website.

| Path                                                                                                                       | Content                                 |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `GET /backlinks/overview`, `/history`, `/composition`                                                                      | Profile now, over time, by kind         |
| `GET /backlinks/packages`, `GET /backlinks/gaps`                                                                           | Package prices and link gaps            |
| `GET /backlinks/second-source`                                                                                             | Links of the second data provider       |
| `GET /backlinks/domains`, `/links`, `/anchors`, `/pages`, `/changes`, `/sources`, `/unlinked-pages`                        | Lists with filters                      |
| `PATCH /backlinks/domains/{domain}`, `POST /backlinks/domains/bulk`                                                        | Mark one or several linking domains     |
| `GET` and `POST /backlinks/verifications`, `GET /backlinks/verifications/{id}`                                             | Start a link check, list and read them  |
| `GET /backlinks/checks`, `GET` and `DELETE /backlinks/checks/{id}`, `POST …/{id}/restore`                                  | Saved lists, trash for 30 days and back |
| `GET` and `POST /backlinks/imports`, `DELETE /backlinks/imports/{id}`, `POST …/{id}/restore`                               | Link reports of the Search Console      |
| `GET /domain-checks`, `GET` and `DELETE /domain-checks/{check}`, `/rows`, `/export`, `POST …/cancel`, `/adopt`, `/restore` | Checks of other domains                 |
| `POST /backlinks/lost/tasks`                                                                                               | Tasks for lost domains                  |
| `POST /backlinks/previews`, `POST /domain-checks/previews`                                                                 | Price of link lists, price of a check   |
| `GET /backlinks/export`                                                                                                    | One list as a file                      |

The shortened paths of a row continue its first one.
