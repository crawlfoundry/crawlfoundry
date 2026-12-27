# Keyword research through MCP and API

A [connected program](mcp.md) starts a [keyword research](keyword-discovery.md), reads what it finds and takes good keywords into the keyword table. It also reads the stored search results. Reading and starting are free. Buying more data needs a right of its own. Result pages of any phrase, their course and the comparison with the first ten results are described in [result pages](mcp-serps.md).

In `research_get`, choose `keyword` to see the competitor’s `position` and public `page` in `origins`. The top-level position of the keyword still belongs to your website. The `keyword` and `keywords` views and `research_metrics` can include `serpLinks` and `additionalIntents`. See [keyword figures](mcp-keywords.md). These fields follow the same sharing permissions as the figures they accompany.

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

Use `research_ideas` with `towns` for stored search volume location codes. For search results or to load the location list use `local_businesses` with `places`.

A research started twice within ten minutes with the same phrases is the same research. A research with search queries of your own also needs the right to read Search Console.

## Organize a research

For keywords, `change` is the percentage change from the same month last year. If the series only covers twelve months, the month after it counts. It is `null` if both are missing or the baseline is zero. Use `trend` or `-trend` to sort and `trendMin` and `trendMax` to filter. Selecting a town uses its local figures.

- **Hide:** `research_save` with `action: mark` and `hidden: true` takes what does not fit out of lists, counts, files and purchases of this research. The filter `hidden` shows it, and `hidden: false` brings it back.
- **Own topics:** Beside the computed topics a research can have up to 200 of its own. They stay when the research grows. A deleted topic stays in the trash for 30 days. Until it comes back its keywords have their computed topic again.
- **Note:** `note` records what the research was for. `keep` keeps it for good.

## Buy more data

`research_preview` with `action: research` names the price before anything is bought. It needs the right `buy`.

| `data`         | What you get                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `metrics`      | Search volume, difficulty and click price for up to 700 keywords of a research                                                |
| `related`      | More keywords around the seeds or around chosen ones                                                                          |
| `competitor`   | Keywords another domain ranks for, with `gap` only those your website lacks                                                   |
| `ai_searches`  | What AI models search for to answer questions about your topic                                                                |
| `local_volume` | Search volume of one town for up to 1,000 keywords at one fixed price. `place` comes from `research_ideas` with `view: towns` |

The preview shows the maximum, what is already stored or on its way, and whether the budget of the connection covers it. It buys nothing. `purchases_confirm` with the `previewId` orders within five minutes. Without a budget a person is asked first. Results appear in `research_get`.

If SE Ranking comes first for keyword ideas, `related` buys there: one item `second_source` in euros and one confirmation. If programs may not use it, the preview is refused with `not_shared` and names the consent that is missing. Nobody else takes its place. `origin` in the answers of a research names who comes first.

Stored keywords of a rival from the domain overview cost nothing. The preview adds them to the research at once.

The search interest of any phrase over several years and its [season](mcp-evaluations.md#season) need no research.

## Bought data

Figures, related keywords, keywords of competitors and result pages are bought from a data supplier. A program sees them only if the agreement with the supplier covers programs. Otherwise `missing` says `not_shared`, and keywords that only a purchase found are left out. Suggestions, own queries and the searches of AI models are always readable. Operators find the setting in [exports of bought data](market-export.md).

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
