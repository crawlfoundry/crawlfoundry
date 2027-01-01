# Result pages through MCP and API

A [connected program](mcp.md) looks up the search results of any phrase, also of one that nobody saved as a keyword. It reads how a result page changed over twelve months and compares a page of the website with the first ten results.

Google searches can take up to 260 seconds while redirects are resolved at no extra cost. In `serp_get`, `unknown` lists positions whose websites could not be identified. A missing position on such a page does not mean the website was absent. Even with an empty `results` list, you can still read the available questions, related searches and result types.

With Connect, update the relay before the installations that use it. Older relays refuse the new search option before sending the request to the supplier.

## Ask like this

- "Who ranks for _garden shed permit_ in Munich, and what do these pages cover that ours does not?"
- "How stable were the first ten results for our main phrases over the last year?"
- "Compare our shed page with the first ten results and list the gaps."

## Tools

| Tool                                         | What it does                                                                                             | Right  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------ |
| `research_preview` with `serp_pages`         | Price of current result pages for up to 100 phrases by country, language, device and place               | `buy`  |
| `research_preview` with `serp_history`       | Price of the first ten results of each of the last twelve months for up to 100 phrases                   | `buy`  |
| `serp_get` with `lookups` and `lookup`       | All looked-up pages, and one of them with results, questions and related searches                        | `read` |
| `serp_get` with `history`                    | Course of a saved keyword or of any phrase, and how stable the first ten are                             | `read` |
| `serp_get` with `course`                     | Place of each website among the first ten, month by month, the own one first                             | `read` |
| `serp_benchmark`                             | Compares a page of the website with the first ten results, or shows only them before a page exists. Free | `run`  |
| `serp_get` with `benchmarks` and `benchmark` | All comparisons, and one of them with page kind, median, gaps and missing topics                         | `read` |

A preview buys nothing. `purchases_confirm` orders exactly what it showed, for at most the amount it named. Without a budget a person decides.

## What costs money

- A result page counts per phrase and per ten results. Depth 20 costs twice as much as depth 10.
- Pages younger than a day and courses younger than 30 days are used again for free. This also holds for pages of saved keywords. Buying them again needs the approval of a person.
- The course has a maximum of 60 stored result pages per phrase. Only delivered pages are charged, the rest is released.
- If an answer gets lost, nothing is ordered a second time. The amount stays reserved until the receipt is clear.
- The content of a page stays for 400 days, its position, courses and comparisons for three years.

A program sees bought pages only if the agreement with the supplier covers programs. Otherwise the answer is `not_shared`. Operators find the setting in [exports of bought data](market-export.md).

## Course over twelve months

Months from a bought course say `from: archive`. They cover the whole country and carry no device. Own measurements say `from: measured`. If both exist for the same period, the own one counts.

`serp_get` with `course` gives the same months as a place for each website, at most twelve months back. `measuredAt: null` means that no result page is stored for that month. `unknown` lists unreadable places in the top ten. For those months a `null` in `positions` means the position is unknown. The CSV shows `unknown`. In a fully readable month, `null` means the website was outside the top ten.

For CSV, use `serp_get` with `view: course_export` or `POST /serp-course/export`. Send the search in `subject`, for example `{"subject":{"phrase":"roses","market":"DE","language":"de","device":"desktop","location":null}}`. Read `items[].line` in order across all pages. The first line lists the months.

`serp_get` with `lookups` and `newest: true` names only the newest page for each phrase, country, language, device and place.

## Comparison with the results

The own crawler opens the own page and the first ten pages, one page of a website at a time. It respects robots.txt. Only addresses from a stored result page can be compared, up to 1,000 pages a day for each website. Stored are counts, headings and single words, never the text of a page. While no own page ranks and you name none, only the results are opened. Their median and their topics then show what a new page needs.

- `kind` names the kind of a page: `offer` for a product or category, `guide` for a guide, `home` for the home page and `other` for everything without a clear sign. `sign` says what it was read from, such as `product_data` for product data in the source or `path_words` for a word in the address. If the signs contradict each other, the kind is `other` and the sign `mixed`.
- The median comes from pages of the same kind as the own one, because a guide and a product page together give no useful middle. If the own kind is unknown or fewer than three results share it, all count. `basis` names what applies and `basisReason` why. With `basis=all` all of them always count.
- `measures` names for words, headings, internal links, external links and authority the own value, the median and the gap to it.
- `topics` are words that at least half of these pages use and the own one does not. It needs at least three read pages. `missingTopics` counts them for each page.
- The authority comes from saved [link data](mcp-backlinks.md) and needs the right to read backlinks. If it is missing, `missing` names the reason.
- A page that could not be read says why, such as `robots` or `status`.

The numbers describe the pages that rank today. They are no target and no promise of a position.

Use `serp_get` with `view: course_export` for the monthly positions as a file. For saved results, comparisons and trends, see [how to delete and restore entries](mcp-research.md).

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                    | Content                                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `POST /serp-lookups/preview`, `/serp-history/preview`                   | Prices, then `POST /purchases` confirms                              |
| `GET /serp-lookups`, `/serp-lookups/{lookupId}`                         | Looked-up pages                                                      |
| `GET /serp-lookups/export`                                              | Looked-up pages as CSV, Excel or JSON, one line for each result      |
| `DELETE /serp-lookups/{lookupId}` and `POST …/restore`                  | Trash for 30 days and back                                           |
| `GET /serp-history?phrase=…&market=DE&language=de`                      | Course of any phrase. With `keywordId` that of a saved keyword       |
| `GET /serp-course?phrase=…&market=DE&language=de`                       | Place of each website by month. With `keywordId` for a saved keyword |
| `POST` and `GET /serp-benchmarks`, `GET /serp-benchmarks/{benchmarkId}` | Start, list and read comparisons                                     |
| `GET /serp-benchmarks/{benchmarkId}/export`                             | A comparison as a file                                               |
| `DELETE /serp-benchmarks/{benchmarkId}` and `POST …/restore`            | Trash for 30 days and back                                           |

`serp_get` with `page`, `pages`, `changes` and `competitors` reads the result pages of saved keywords. They are described in [keyword research](mcp-research.md).
