# Search Console and Google index through MCP and API

A [connected program](mcp.md) reads your real clicks and impressions, finds opportunities and losses and tells you which pages Google has not taken in.

These calls are free. Use `index_status` with `view: overview` for Google indexing. For [Bing](bing.md), `bing_performance` offers `view: compare`, `course` and `links`. Google and Bing figures stay separate.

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

For `search_performance`, use `view: connection` to check access and `view: query_pages` for query and page pairs.

- `search_console_site_read` offers `view: series`, `index_page_by_id` with `pageId`, `export` and `index_export`.
- `search_console_site_write` starts index monitoring with `POST /index`.
- `search_console_site_run` refreshes local clicks with `POST /search/local-clicks`. You also need read access to `local`.

## Google AI answers

In chat or MCP ask for Google AI impressions and clicks with `search_performance`, view `summary`. The same `searchAi` field is available on the REST summary and series. It reports the latest 28 final days, the preceding 28 days and up to ten pages by impressions. Each period has its own dates. With `interval`, daily AI counts follow the requested date range. The pages view and page details include matched page values. Day and page exports include AI counts.

These are part of the overall figures. Never add them. There is no AI position or query breakdown. Google may omit pages. An empty successful measurement means zero. An absent field, `unknown`, or a missing page means no measurement. `unsupported` means that Google does not yet provide the figures for this property. History starts on May 18, 2026 at the earliest.

## Periods and gaps

In the overview you can fetch more rows for the selected report. The table, details and export show the last day Google delivered for each period.

`period` counts back from the last day with data, because Google delivers two to three days later. `known` and `days` say how many days of the period are there. With `interval` a week or month with missing days names its own `known`, so its sum is not a drop. Queries and pages exist for periods that were read as a whole. If one is missing, `missing` names the reason `not_measured` and `search_sync` with `action: google` and the same `period` reads it.

Use `compare: previous` for the preceding period or `compare: year` for the same number of days starting a year earlier. Only individual search rows have a 90-day limit. If those days are missing, `before` and `change` are `null` and `missing` says `no_comparison`. `availableFrom` gives the first stored day when known.

The view `movers` lists either losers or winners. `difference` adds up only these, among the queries or pages Google names. The change of the whole website is in `search_performance`.

Only a person can connect. `search_console_save` with `action: connect` returns the link for it.

After sign-in, use `search_console_save` with `action: property` or `PATCH /search-console` to select another property or change daily updates. Use `action: index` to change index monitoring.

With an `interval`, `search_performance` and the REST series include `googleUpdates` for the selected period. `googleUpdateCoverage.from` gives the start of the list and `asOf` its last review date. The list is updated with releases and may have gaps. Each overlapping entry includes its name, source, start and end. An ongoing update has `to: null`. An estimated end has `approximateEnd: true`. Overlap alone cannot explain a change.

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
