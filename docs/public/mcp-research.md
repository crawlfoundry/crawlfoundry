# Keyword research through MCP and API

A [connected program](mcp.md) starts a [keyword research](keyword-discovery.md), reads what it finds and takes good keywords into the keyword table. It also reads the stored search results. Reading and starting are free. Buying more data needs a right of its own. Result pages of any phrase, their course and the comparison with the first ten results are described in [result pages](mcp-serps.md).

In `research_get`, choose `keyword` to see the competitor’s `position` and public `page` in `origins`. The top-level position of the keyword still belongs to your website. The `keyword` and `keywords` views and `research_metrics` can include `serpLinks` and `additionalIntents`. See [keyword figures](mcp-keywords.md). These fields follow the same sharing permissions as the figures they accompany.

In `research_get`, use `filter.question=true` in the `keywords` view for questions. Narrow them with `filter.questionWords`, for example `how`. `?` means a question mark without a recognized opening word. [Saved keywords](mcp-keywords.md) use the same rule.

## Ask like this

- "Find topics around _garden shed_ and suggest a page for each."
- "Which questions do people ask about sheds, and which of them do we not answer yet?"
- "Who ranks for our ten most important keywords, and what changed since the last measurement?"

## Tools

| Tool               | What it does                                                                                                                                                                                    | Right   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `research_ideas`   | Quick suggestions, questions, own queries with potential, known competitors and towns. Stores nothing                                                                                           | `read`  |
| `research_start`   | Starts a research for up to 20 phrases or extends one. It is ready after about a minute                                                                                                         | `run`   |
| `research_get`     | Lists researches and reads keywords, topics, questions, searches of AI models, comparisons and purchases                                                                                        | `read`  |
| `research_metrics` | Known figures for up to 700 phrases from saved keywords and earlier research                                                                                                                    | `read`  |
| `research_save`    | `save` takes keywords into the keyword table, by phrase or by filter, and also needs `write` for keywords. `mark` hides what does not fit or sorts it into own topics, `run` sets name and note | `write` |
| `research_preview` | Names the price of data before buying it: `research` more data for a research, `serp_pages` and `serp_history` [result pages](mcp-serps.md), `trends` [searches since 2019](mcp-evaluations.md) | `buy`   |
| `serp_get`         | Stored result pages of saved keywords, changes, stability and the strongest domains                                                                                                             | `read`  |

Use `research_ideas` with `view: towns` for stored search volume location codes. For search results, look up town codes with [`local_businesses`](mcp-local.md) and `view: places`. Loading a missing list requires `run`.

A research started twice within ten minutes with the same phrases is the same research. A research with search queries of your own also needs the right to read Search Console.

## Question sources through Connect

Call `research_ideas` with `view: "question_sources"` or `GET /api/v1/sites/{siteId}/research/question-sources`. This free check requires research read access. Add `ai: true` (REST `?ai=true`) to include AI markets. This also requires AI visibility read access.

- `googleQuestions` indicates support for a question pattern with Google search volume above zero.
- `aiMarkets` lists `market`, `language` and `platforms` (`google` or `chat_gpt`) for AI questions, including the positive demand filter. Without `ai` the list is empty.

With an older relay or without an active share for the organization, the result is `{"googleQuestions":false,"aiMarkets":[]}`. Offer only the options returned. An empty list can also mean the AI markets could not be loaded. This check gives no purchase approval or price.

## Organize a research

REST and MCP share the same filters. Include at least one letter or number in `filter.starts` and in each entry of `filter.include`. Set `filter.tab` to `chances`, `new`, `questions`, `fanout`, `easy` or `volume` to use a quick filter. Set `filter.topics` to `[null]` for keywords without a topic. List whole phrases in `filter.except` to leave them out of the selection.

Add starting phrases to an existing search with `research_start`, `action: extend`, `run` and `seeds`. Use `research_save` with `action: topic_add`, `run`, `topicName` and either `phrases` or `filter`. Rename the topic with `action: topic_rename`.

For keywords, `change` is the percentage change from the same month last year. If the series only covers twelve months, the month after it counts. It is `null` if both are missing or the baseline is zero. Use `trend` or `-trend` to sort and `trendMin` and `trendMax` to filter. Selecting a town uses its local figures.

- **Hide:** `research_save` with `action: mark` and `hidden: true` takes what does not fit out of lists, counts, files and purchases of this research. The filter `hidden` shows it, and `hidden: false` brings it back.
- **Own topics:** Beside the computed topics a research can have up to 200 of its own. They stay when the research grows. A deleted topic stays in the trash for 30 days. Until it comes back its keywords have their computed topic again.
- **Note:** `note` records what the research was for. `keep` keeps it for good.

## Group questions

For `research_get` in the `keywords` view and `GET /research-runs/{run}/keywords`, use `filter.groupedQuestions=true`. Results count groups before paging. `items[].group` and `groups` use `demand`, `unknown`, `low` and `unrelated` in that order. Each entry under `variants` has its own figures and sources. Saving by filter includes all matching variants. Name exact phrases to save individual questions. The research summary counts discarded entries by reason in `rejected`.

Use `data: questions` in `research_preview` or `POST /research-runs/{run}/orders/preview`. `emptyCents` is the maximum for a valid empty result. It remains reusable for free for 30 days. For `metrics`, `omitted.reason=length` flags long questions. `lengthCount` counts them and the remainder of `count` exceeds the purchase limit.

## Buy more data

`research_preview` with `action: research` names the price before anything is bought. It needs the right `buy`.

| `data`         | What you get                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `metrics`      | Search volume, difficulty and click price for up to 700 keywords of a research                                                |
| `questions`    | Google questions, up to 100 per term                                                                                          |
| `related`      | More keywords around the seeds or around chosen ones                                                                          |
| `competitor`   | Keywords another domain ranks for, with `gap` only those your website lacks                                                   |
| `ai_searches`  | What AI models search for to answer questions about your topic                                                                |
| `local_volume` | Search volume of one town for up to 1,000 keywords at one fixed price. `place` comes from `research_ideas` with `view: towns` |

The preview shows the maximum, free reuse, pending orders and whether the connection budget covers the purchase. Check `expiresAt`. Confirm with `purchases_confirm` and the stored `previewId`. Without a budget, a person must approve first. Read the results with `research_get`.

With two accounts of your own, `research_preview` and `POST /research-runs/{run}/orders/preview` accept an optional `supplier` for `related` and `questions`. Use `dataforseo` or `seranking`. Omit it for your usual supplier. For both, get a preview for each and confirm each separately with `purchases_confirm` or `POST /purchases`. Check the remaining capacity and budget before the second purchase. Each approval covers one order.

If SE Ranking comes first for keyword ideas, `related` buys there: one item `second_source` in euros and one confirmation. If programs may not use it, the preview is refused with `not_shared` and names the consent that is missing. Nobody else takes its place. `origin` in the answers of a research names who comes first.

Stored keywords of a rival from the domain overview cost nothing. The preview adds them to the research at once.

The search interest of any phrase over several years and its [season](mcp-evaluations.md#season) need no research.

## Bought data

With `buy` access, pass the order’s `id` as `orderId` to `research_get` with `view: orders` or to `GET /research-runs/{run}/orders`. The response includes that order and its receipt. Older receipts can have an empty `receipt.lines` list.

Figures, related keywords, keywords of competitors and result pages are bought from a data supplier. A program sees them only if the agreement with the supplier covers programs. Otherwise `missing` says `not_shared`, and keywords that only a purchase found are left out. Suggestions, own queries and the searches of AI models are always readable. Operators find the setting in [exports of bought data](market-export.md).

Use `research_site_read` with `view: export`, `lookups_export`, `benchmark_export` or `trends_export` to get a file. Use `research_site_delete` with `action: delete` for a research run. To restore it, use `research_site_write` with `action: restore`. For a topic, use `topic_delete` or `topic_restore`. The same pattern applies to `lookup`, `benchmark` and `trend`.

For a saved search result, comparison or trend, use `research_site_delete` with `action: lookup_delete`, `benchmark_delete` or `trend_delete`. Restore it with `research_site_write` and `lookup_restore`, `benchmark_restore` or `trend_restore`. The corresponding fields are `lookupId`, `benchmarkId` and `trendId`.

`starts` lists your own queries with potential. With `market` and `language` it only names queries on places 4 to 20 whose rankings are not tracked in that market yet.

## REST paths

These paths are below `/api/v1/sites/{siteId}`. `{run}` is the number of the research.

| Path                                                                                          | Content                                               |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `GET /research/ideas`, `/questions`, `/starts`, `/competitors`, `/models`, `/towns`           | Before a research starts                              |
| `GET` and `POST /research-runs`, `GET` and `PATCH /research-runs/{run}`                       | List, start, read, name, keep and annotate researches |
| `POST /research-runs/{run}/seeds`                                                             | Add phrases                                           |
| `GET /research-runs/{run}/keywords`, `/topics`, `/questions`, `/fanouts`                      | What it found                                         |
| `PATCH /research-runs/{run}/keywords`                                                         | Hide keywords, show them again or give them a topic   |
| `POST /research-runs/{run}/topics`, `PATCH` and `DELETE …/topics/{topicId}`, `POST …/restore` | Add, rename, delete and restore own topics            |
| `GET /research-runs/{run}/compare`, `/orders`                                                 | Against an older research, purchases of the research  |
| `POST /research-runs/{run}/keywords/bulk`                                                     | Take keywords into the keyword table                  |
| `DELETE /research-runs/{run}` and `POST …/restore`                                            | Trash for 30 days and back                            |
| `GET /research-runs/{run}/export`                                                             | Keywords as CSV, Excel or JSON                        |
| `POST /research-runs/{run}/orders/preview`                                                    | Price of more data                                    |
| `POST /keyword-metrics/lookup`                                                                | Known figures for phrases                             |
| `GET /serps`, `/serps/{keywordId}`, `/serps/changes`                                          | Result pages and what changed on them                 |
| `GET /serp-history`, `/serp-competitors`                                                      | How stable a page is, strongest domains               |

## AI questions as a source

With `research_get` and `view=summary` or `GET /research-runs/{run}`, look for `source=ai_answers` in `sources`. Its optional `omitted` counts new questions from the latest delivery left out by the 5,000 candidate limit. Existing questions keep their sources. If the Google questions preview returns `unavailable`, retry later. The free check did not start a purchase.

`research_ideas` with `view=question_sources` and `ai=true` or `GET /research/question-sources?ai=true` returns `aiMarkets`. Use only listed combinations. Map `chat_gpt` to `chatgpt` when [buying](mcp-ai-visibility.md). Retry later for `aiUnavailable=unavailable`. Use `research_get` with `view=keywords` and `filter.sources=["ai_answers"]` to see results. `filter.groupedQuestions=true` preserves each variant's values. `volume` counts Google searches. `aiRequests` gives the estimate for ChatGPT. Both `research_get` and `keywords_list` include it without `fields`. To see why a figure is missing, include `aiRequestsReason` in `fields`. Each entry in `citations` has `engine`, `place` and `observedAt`.
