# Rankings through MCP and API

A [connected program](mcp.md) reads the measured positions of your watched keywords, narrows down why a ranking fell and decides which keywords are watched. Reading is free. It can also measure now, after a preview of the price.

## Ask like this

- "How did our rankings develop in the last three months, and who overtook us?"
- "Why did _garden shed_ drop at the beginning of December?"
- "Measure my top 20 keywords again now."
- "Watch these five keywords and tell me what the next measurement will cost."

## Tools

With `rankings_keywords`, `absolute` is the position among all results. `above` lists the recorded first-page elements above it in order. It is empty if none were above it and `null` if that page or position is unavailable.

| Tool                  | What it does                                                                                                                                                                                                                                   | Right   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `rankings_get`        | `summary`, `timeline`, `movers`, `groups` by page, directory, topic, list or tag, `cannibalization`, competitors in four views, `heatmap`, `scatter`, elements of the result pages                                                             | `read`  |
| `rankings_keywords`   | `table` filters and sorts, `keyword` shows one in full, `history` its course, `diagnosis` what may explain a loss, with dated evidence, what speaks against it and which data is missing, `suggestions` keywords worth watching, `saved_views` | `read`  |
| `rankings_track`      | `add`, `change`, `bulk` and `stop` watching, with target page, tags, lists, topic and priority. `import` takes over an older measurement, for example from another tool                                                                        | `write` |
| `rankings_preview`    | Shows what measuring watched keywords now costs. Buys nothing                                                                                                                                                                                  | `buy`   |
| `rankings_views_save` | Saves a filter of the table as a view                                                                                                                                                                                                          | `write` |

Only `suggestions` accepts `tracked` in `fields`. In `table` it is a filter. For `rankings.keywords`, `exports_create` accepts either `filter.tracked` or `filter.filter.tracked` once. For one-off data on arbitrary phrases use `keyword_data_preview`.

The view `diagnosis` takes a keyword as text, one saved keyword or a page of your website. It names possible causes, never a certain one. Each comes with the next step to check it. It is the same answer as in the tab **Losses** of the app.

With `from` and `to` it looks for the largest loss between two days, with `changeDate` around one day. For a single keyword the answer also holds `course`: the days on which the place changed, the other websites, page titles, words and elements of the result page. `firstSeen` and `lastSeen` are the days of the checks, so a change lies between them. `estimatedVisits` is a rounded estimate from search volume and usual click rates. If saved lists show that domains stopped linking to the page, the cause `linksLost` names them. Without such lists `gaps` says so. `pagesAhead` compares with the pages ahead and is `null` until somebody asked for that free comparison.

If clicks are missing, the answer says why. Search Console is not connected, holds nothing for these days, or names no row of its own for this query. Google leaves out rare queries.

Wherever one keyword is meant, its text works as well as its ID. If the text fits several keywords, for example on mobile and desktop, the error names each of them with its ID.

`volumeMeasured` stands beside a search volume and `cpcMeasured` beside a click price. `by` says who measured it: `dataforseo`, `seranking`, `entered` for figures somebody typed in or imported, or `research` for figures from a keyword research, which keeps no supplier. `at` is the time. Both are left out if the source is not known. In `table`, ask for it with `fields`.

Changes compare with the state when the period began. A keyword first measured later counts as new. For `7d`, or with `baseline=previous`, they compare with the measurement before the newest. If measuring only began within the period, `movers` does the same. `movers` and the table name the baseline they used. The sentence of `summary` counts winners and losers with `sinceStart`. `sinceLast` counts them against the measurement before the newest and names its day.

All of these views count watched keywords only. A single measurement of another keyword changes none of the figures. `filter` with `tracked: false` reads the others.

Use `band=unranked` for all measured keywords without a hit. `notFound` selects those checked to position 100 and `beyond` selects shorter checks.

`compared` holds visibility and average position before and now for the same keywords, and says how many those are. A keyword that joined later therefore never looks like a gain. `averageOf` is the number of keywords with a place behind an average position. Keywords that were searched and not found are counted in `notFound`, and a competitor without a stored result list is `null`.

In `rankings_get`, use `view: serp_features` for the result types. Choose `view: serp_keywords` and `type` for the underlying keywords. Use `changed` to narrow the results.

## Measure now

`rankings_preview` names the price for all watched keywords, for a choice such as the best 20, for named keywords or for what an earlier run did not deliver. It buys nothing. `purchases_confirm` orders exactly that within [the budget](mcp.md#budget-and-purchases) or asks you.

- A keyword measured within the last day is reused for free. Measuring it again with `fresh` always needs the approval of a person.
- With `maxCents` you name the most it may cost. The preview then shows the largest measurement within it, first with less depth, then with fewer keywords. `fitted` says how many of them are left.
- `maximumCents` holds back a second measurement of keywords that suddenly lose their place. `expectedCents` is the price without it. What is not needed is released.
- What is on its way already stands in `running` and is not ordered twice.
- `second_measurement` sets money aside for keywords whose position looks doubtful. They are measured once more. What is not needed is released.
- Fewer results per search with `depth` cost less and miss a website further down.

## Watching costs money at the next run

A running paid schedule measures whatever is watched. That is why every answer of `rankings_track` names the watched keywords, the cost of the next run before and after, and the limit you confirmed.

- Without a running paid schedule the right `write` is enough.
- If a running paid schedule reads the keywords, the program also needs `buy`. Otherwise it is refused, and the answer names the schedule.
- A change beyond the confirmed limit is refused as a whole with `limit_reached`. The answer says how many keywords still fit.

Priority, lists and topics can also move keywords into a schedule that filters by them. If that takes a run beyond its limit, the run is skipped, costs nothing and shows up in the history of the schedule.

## Longer histories and Google updates

Use `from` and `to` for up to 732 days including both dates. For the app’s **24 months**, use the dates shown in [Rankings](periods.md). The `period` field has no `24m` option. This also applies to the history export. For large files, narrow the selection or choose weeks or months. A file can hold up to 100 MiB. Top 10 evidence still covers 400 days.

REST and MCP include `googleUpdates` in `timeline`, `competitor_timeline` and keyword `history`. `googleUpdateCoverage.from` gives the start of the list and `asOf` its last review date. The list is updated with releases and may have gaps. Each overlapping entry includes its name, source, start and end. An ongoing update has `to: null`. An estimated end has `approximateEnd: true`. Overlap alone cannot explain a change.

## Missing data

A day without a measurement stays empty and is never a loss. `missing` names every gap with its reason. `not_shared` means that the agreement with the data supplier does not cover programs. In the app you still see these positions.

Use `rankings_site_read` with `view: results`, `measurements`, `measurement` or `export`. To stop a measurement, use `rankings_site_run`. Requests already sent still count. To delete an imported reading or a view, use `rankings_site_delete` with `action: reading_delete` or `view_delete`. To restore one, use `rankings_site_write` with `action: reading_restore` or `view_restore`.

## REST paths

The table uses `/api/v1/sites/{siteId}/rankings` as its base. Use the full path shown for purchase confirmation.

| Path                                                                                       | Content                                                                           |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `GET /summary`, `/timeline`, `/movers`, `/groups`, `/cannibalization`                      | State, course, winners and losers, groups, competing pages                        |
| `GET` and `POST /keywords`, `GET`, `PATCH` and `DELETE /keywords/{keywordId}`              | Find, watch, read, change and stop watching                                       |
| `POST /keywords/bulk`                                                                      | Change many                                                                       |
| `GET /keywords/{keywordId}/history`, `/keywords/{keywordId}/serp`                          | Course, stored result page of a day                                               |
| `GET /diagnosis`, `/suggestions`, `/heatmap`, `/scatter`                                   | Causes of a loss, ideas, positions side by side and by search volume              |
| `GET /competitors`, `/competitors/timeline`, `/competitors/overlap`, `/competitors/matrix` | Other websites in the same results                                                |
| `GET /serp-features`, `/serp-features/keywords`                                            | Elements of the result pages                                                      |
| `POST /readings`, `DELETE /readings/{keywordId}` and `POST …/restore`                      | Import an older measurement, trash and back                                       |
| `GET` and `POST /views`, `PATCH` and `DELETE /views/{viewId}` and `POST …/restore`         | Saved views                                                                       |
| `GET /measurements`, `/measurements/{runId}`, `POST …/cancel`                              | Runs with progress and cost                                                       |
| `POST /measurements/preview`                                                               | Price of a measurement now, then `POST /api/v1/sites/{siteId}/purchases` confirms |
| `GET /export`                                                                              | A selection as a file                                                             |
