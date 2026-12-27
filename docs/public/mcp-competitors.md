# Competitors through MCP and API

A [connected program](mcp.md) keeps your list of competitors, compares your website with them and turns gaps into keywords or tasks. Every answer comes from stored data and is free. Only a purchase you confirm or cover with a budget costs money.

## Ask like this

- "Who is ahead of us, and in which topics?"
- "Which keywords do our competitors rank for and we do not? Make tasks of the best five."
- "Who links to two of our competitors but not to us?"

## Tools

| Tool                  | What it does                                                                                                                                                                                                                                                       | Right   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `competitors_get`     | `list` shows confirmed, suggested or hidden competitors, `one` a single one. `overview`, `topics`, `keywords` side by side, `history` by month, `duel` of two domains. `gaps`: keywords they rank for and you do not, `link_gaps`: domains that do not link to you | `read`  |
| `competitors_save`    | `add`, `change`, `set` for several at once, `remove`. `gap_keywords` saves gaps as keywords, makes tasks of them or hides them. `gap_links` marks linking domains as important or ignored. `gap_link_tasks` opens one task per missing domain                      | `write` |
| `competitors_preview` | Shows what fresh figures, keyword gaps and link gaps cost. Buys nothing                                                                                                                                                                                            | `buy`   |

Tasks belong to the Action Center, so a program also needs the right to write there. The same keyword or domain never gets a second task.

Comparisons use the confirmed competitors. A suggestion joins in once somebody confirms it.

`counts` in `list` counts all competitors by state, `page.total` only those of the chosen state. `overlap` and `visibility` are shares from 0 to 1: of the keywords you rank for, and of the clicks first places everywhere would bring. In `duel`, `before` holds the places before a change of lead, and `asOf` is the day of the newest measurement.

In `keywords`, `duel` and `gaps`, `volumeMeasured` says who measured the search volume and when, as in [rankings](mcp-rankings.md).

Figures in `gaps` belong to the bought list and its day. If `research_metrics` names other ones for the same phrase, those count.

## Missing data

`unknown` names competitors without saved data for the comparison. They are neither ahead nor behind. Measured positions come from [rank tracking](rankings.md), traffic and links are estimates.

Bought lists reach a program only where the agreement with the data supplier covers it. Otherwise the answer says `not_shared`.

The competition view compares rankings in the selected market, language, device and optional location. A duel counts every measured keyword and labels the number of points drawn. Partial gap reports show how many results were saved. Hidden keywords, ignored referring domains and keywords you have since ranked for drop out of the list.

The comparison chart shows up to 18 completed months of domain history and 12 of link history by default. It shows fewer months if the supplier returns less data or your limit is lower.

You can request fresh figures after 14 days for your site, 30 days for another domain and 7 days for links. Monthly histories renew in the next calendar month. Open the purchase window to see age and price, select the reports and check the separate preview. Only confirming the maximum starts a purchase. You cannot pay twice for the same report on the same day.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                             | Content                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET` and `POST /competitors`, `GET`, `PATCH` and `DELETE /competitors/{domain}` | List, add, look at, change and remove                                   |
| `POST /competitors/bulk`                                                         | Confirm, hide or remove several                                         |
| `GET /competitors/overview`, `/competitors/topics`, `/competitors/keywords`      | Side by side as a whole, by topic, by keyword                           |
| `GET /competitors/history`, `/competitors/{domain}/duel`                         | Months, two domains in detail                                           |
| `GET /keyword-gaps`, `POST /keyword-gaps/bulk`                                   | Missing keywords, save them or make tasks                               |
| `GET /link-gaps`, `POST /link-gaps/bulk`                                         | Missing linking domains, mark them                                      |
| `POST /link-gaps/tasks`                                                          | Tasks for missing linking domains                                       |
| `POST /competitors/previews`                                                     | Price of figures and gaps                                               |
| `GET /competitors/export`                                                        | Figures, months, gaps, topics, positions by keyword or a duel as a file |
