# Domains through MCP and API

A [connected program](mcp.md) reads what a domain ranks for, how it develops and where its chances are. That works for your website and for every other domain with saved data. Reading uses stored data and is free.

Traffic and its value are estimates. An answer names the day of its data and every part it leaves out, with the reason.

## Ask like this

- "How does our domain stand, and what should we do first?"
- "Why did our traffic drop since September?"
- "What does example.com rank for in the top 10? Save the ten best keywords in the list Ideas."

## Tools

| Tool               | What it does                                                                                                                                                                                                                                                                                                                                          | Right   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `domains_get`      | `summary` for the start, `overview` for figures with their change, `opportunities`, `rankings` by position, `market` for topics and search intent, `history` by month, `status` for missing or outdated data. `pages` lists the strongest pages, `rivals` the domains with the same keywords, `second_source` the figures of the second data provider | `read`  |
| `domains_keywords` | `list` with filters for position, volume, movement and page, `page` for one page, `history` for one keyword                                                                                                                                                                                                                                           | `read`  |
| `domains_history`  | `trends` as series, `changes` between two days, `timeline` of earlier fetches, `snapshots` and `snapshot` for saved lists                                                                                                                                                                                                                             | `read`  |
| `domains_compare`  | `figures` puts domains side by side, `saved` lists the domains with data                                                                                                                                                                                                                                                                              | `read`  |
| `domains_save`     | `keywords` takes keywords over, by name or as every match of a filter. `check` stores a [bulk check](mcp-evaluations.md) from figures that are there                                                                                                                                                                                                  | `write` |
| `domains_preview`  | `data` shows what fresh figures, keywords, history, pages and rivals of a domain cost, `check` the price of a [bulk check](mcp-evaluations.md). Buys nothing                                                                                                                                                                                          | `buy`   |

Use `domains_get` with `history` for year-on-year comparisons and `domains_history` with `changes` for changes between two days. The history includes the calendar months touched by your dates. Daily link counts and changes include both dates. The year-on-year comparison stays separate.

Ranking history defaults to 18 completed months within the supplier limit. The price preview accounts for reusable months. Shorter saved series remain readable.

Without `domain` a tool means the website itself. Without `market` and `language` it takes those of the website. Name both or none.

Search the free library with `domains_site_read`, `view: library` and `selection` (`POST /domains/library/search`). To save a result, use `domains_site_write` with `action: take_market` or `POST /domains/library`. Send the same `selection`, the chosen `reference`, `maximumCents: 0` and `confirmed: true`.

## Recent domains and suggestions

Use `domains_compare` with `view: "recent"` or `GET /domains/recent` for the last 20 domains opened by the connection owner on this website. With `view: "modules"` or `GET /domains/modules`, pass up to 20 names in `domains`. Both return the day and freshness of saved parts. Visits and the last 12 available monthly values come from saved profiles. For one price use `domains_preview` or `POST /domains/{domain}/previews` with buying rights. These calls buy nothing.

## Different figures for the same thing

Every saved list keeps the figures of its own day. Volume, difficulty and intent in `domains_keywords` can therefore differ from `research_metrics`, which names the newest saved ones. The traffic of single pages comes from a list of its own and does not have to add up to the traffic of the domain. `domains_compare` also takes a domain of which only a keyword or page list is saved, and `missing` names the fields it cannot fill.

## New and lost keywords

For a free comparison use `domains_keywords` with `view=list` and `state=lost`. For ads use `kind=paid`. Request `paid_keywords` or `lost_keywords` explicitly in `parts` of `domains_preview` with `action=data` or `POST /domains/{domain}/previews`. Both are excluded by default. Read the purchased loss list with `domains_history` using `snapshots` then `snapshot`. Each row has `phrase`, `position` and `url`. Unknown positions and addresses are null. On Connect, a request for `lost_keywords` alone returns `not_configured` (409). A mixed preview identifies the omitted part in `unsuited.part` with `unsuited.reason=not_configured`. Only the remaining items enter the price and order.

A keyword counts as new or lost only if both lists are complete and match in source, market, depth and sort order. Without a comparable earlier list, `proof` is `no_earlier`. With `earlier_partial` or `later_partial` one of them is an excerpt, so a missing keyword proves nothing.

## Bought data

Bought lists reach a program only where the agreement with the data supplier covers it. Otherwise the answer says `not_shared`, and the list stays visible in the app. `domains_preview` shows the price of new data item by item. `purchases_confirm` buys exactly that within [the budget](mcp.md#budget-and-purchases) or asks you. Figures for up to 1,000 domains and pages at once come from the [bulk check](mcp-evaluations.md#bulk-checks).

`second_source` shows what SE Ranking knows about a domain beside your main figures: keywords and traffic, its first keywords with position, volume and page, its rivals, and the months. A month without figures says so in `missing`. `total` counts all rows, `skipped` those that arrived unreadable or twice. The two providers count differently, so never add them up. This data is bought in the app only.

Use `domains_site_read` with `view: export` for a snapshot or `view: check_export` for a check. To delete one, use `domains_site_delete` with `action: delete_snapshot` or `action: check_delete`. To restore it, use `domains_site_write` with `action: restore_snapshot` or `action: check_restore`.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                      | Content                                                       |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /domains`, `/domains/compare`                                                        | Domains with data, several domains side by side               |
| `GET /domains/{domain}`, and below it `/overview`, `/status`, `/opportunities`            | Start, figures, state of the data, chances                    |
| `GET /domains/{domain}/rankings`, `/market`, `/history`, `/trends`, `/timeline`           | Positions, topics, months, series, fetches                    |
| `GET /domains/{domain}/keywords`, `/keywords/{phrase}`, `/pages`, `/pages/keywords`       | Keywords, one keyword over time, pages                        |
| `GET /domains/{domain}/rivals`, `/changes`                                                | Domains with the same keywords, what changed                  |
| `GET /domains/{domain}/second-source`                                                     | Figures of the second data provider                           |
| `POST /domains/{domain}/keywords/bulk`                                                    | Save keywords                                                 |
| `GET /domains/{domain}/export`                                                            | Keywords, chances, pages, rivals, months or changes as a file |
| `POST /domains/{domain}/previews`                                                         | Price of fresh data                                           |
| `GET /domain-snapshots`, `GET` and `DELETE /domain-snapshots/{id}`, `POST …/{id}/restore` | Saved lists, trash for 30 days and back                       |
