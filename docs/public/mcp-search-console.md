# Search Console and Google index through MCP and API

A [connected program](mcp.md) reads your real clicks and impressions, finds opportunities and losses and tells you which pages Google has not taken in.

Everything here is free. The answers come from stored reports. Google is asked only when the program reads or checks. The figures of Bing are kept apart. `bing_performance` sets them beside Google with `view: compare`, see [Connect Bing Webmaster Tools](bing.md).

## Ask like this

- "Which search queries lost clicks last month?"
- "Where am I just behind the first places?"
- "Which pages are missing from the Google index, and why?"

## Tools

| Tool                   | What it does                                                                                                                                          | Right    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `search_performance`   | Totals with comparison and course, queries, pages, pairs of both, devices, countries, sitemaps and the connection                                     | `read`   |
| `search_opportunities` | Queries with room to grow, also winners and losers                                                                                                    | `read`   |
| `index_status`         | The Google index at a glance, per page and over time                                                                                                  | `read`   |
| `search_sync`          | `google` reads new days, if asked a whole period. `index` asks Google right away about up to 25 addresses. `bing` reads new values of [Bing](bing.md) | `run`    |
| `search_console_save`  | Link to connect, property, daily read and the watch of the index                                                                                      | `write`  |
| `search_disconnect`    | Disconnects Search Console (`google`) or Bing (`bing`) and deletes the stored values                                                                  | `delete` |

Use `search_performance` for figures and trends and `search_opportunities` for prioritized opportunities.

Search queries appear only in answers to connections that may read this area.

Clicks and impressions in `search_opportunities` belong to the whole query. `pageImpressions` are those of the named page alone.

## Periods and gaps

In the overview you can fetch more rows for the selected report. The table, details and export show the last day Google delivered for each period.

`period` counts back from the last day with data, because Google delivers two to three days later. `known` and `days` say how many days of the period are there. With `interval` a week or month with missing days names its own `known`, so its sum is not a drop. Queries and pages exist for periods that were read as a whole. If one is missing, `missing` names the reason `not_measured` and `search_sync` with `action: google` and the same `period` reads it.

With `compare` the answer sets another period beside it, for example `year`. If nothing is stored for those days, `before` and `change` are `null` and `missing` says `no_comparison`.

The view `movers` lists either losers or winners. `difference` adds up only these, among the queries or pages Google names. The change of the whole website is in `search_performance`.

Only a person can connect. `search_console_save` with `action: connect` returns the link for it.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                  | Content                                      |
| ------------------------------------------------------------------------------------- | -------------------------------------------- |
| `GET /search-console/summary`, `/search-console/series`                               | Totals and course                            |
| `GET /search-console/queries`, `/search-console/pages`, `/search-console/query-pages` | Queries, pages and pairs                     |
| `GET /search-console/breakdowns`, `/search-console/sitemaps`                          | Devices, countries, appearance and sitemaps  |
| `GET /search-console/opportunities`, `/search-console/movers`                         | Opportunities, winners and losers            |
| `GET`, `PATCH` and `DELETE /search-console`                                           | Read, change and end the connection          |
| `GET /search-console/properties`, `POST /search-console/connect-link`                 | Available properties and the link to connect |
| `POST /search-console/runs`                                                           | Read new values                              |
| `GET /index`, `/index/pages`, `/index/pages/by-url`, `/index/pages/{pageId}`          | Google index at a glance and per page        |
| `GET /index/history`                                                                  | Pages taken in and lost per day              |
| `POST` and `PATCH /index`, `POST /index/checks`                                       | Switch the watch and check right away        |
| `GET /search-console/export`, `/index/export`                                         | As CSV, Excel or JSON                        |
