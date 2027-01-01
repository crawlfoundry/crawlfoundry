# Competitors through MCP and API

A [connected program](mcp.md) keeps your list of competitors, compares your website with them and turns gaps into keywords or tasks. Reading stored data is free. Only a purchase you confirm or cover with a budget costs money.

## Ask like this

- "Who is ahead of us, and in which topics?"
- "Which keywords do our competitors rank for and we do not? Make tasks of the best five."
- "Who links to two of our competitors but not to us?"

## Tools

| Tool                  | What it does                                                                                                                                                                                                                                              | Right   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `competitors_get`     | `list` shows confirmed, suggested or hidden competitors, `one` a single one. `overview`, `topics`, `keywords` side by side, `history` by month, `duel` of two domains. `gaps`: compare saved keyword lists , `link_gaps`: domains that do not link to you | `read`  |
| `competitors_save`    | `add`, `change`, `set` for several at once, `remove`. `gap_keywords` saves gaps as keywords, makes tasks of them or hides them. `gap_links` marks linking domains as important or ignored. `gap_link_tasks` opens one task per missing domain             | `write` |
| `competitors_preview` | Shows what fresh figures, keyword gaps and link gaps cost. Buys nothing                                                                                                                                                                                   | `buy`   |

Tasks belong to the Action Center, so a program also needs the right to write there. The same keyword or domain never gets a second task.

Comparisons use the confirmed competitors. A suggestion joins in once somebody confirms it.

`counts` in `list` counts all competitors by state, `page.total` only those of the chosen state. `overlap` and `visibility` are shares from 0 to 1: of the keywords you rank for, and of the clicks first places everywhere would bring. In `duel`, `before` holds the places before a change of lead, and `asOf` is the day of the newest measurement.

In `keywords`, `duel` and `gaps`, `volumeMeasured` says who measured the search volume and when, as in [rankings](mcp-rankings.md).

Figures in `gaps` belong to the bought list and its day. If `research_metrics` names other ones for the same phrase, those count.

Use `competitors_get` with `view: brand` and `domain` or `GET /competitors/brand/lookup?domain=garten.example` to look up the saved name. This does not add a competitor.

## Change one competitor

Each change takes effect immediately. You can confirm up to ten domains and use names of up to 80 characters. For `competitors_save` and REST, send the last `updatedAt` as `expectedUpdatedAt` when you change or remove a domain. To add only if absent, send `null` on add. If another person changed the entry, you receive `409 conflict`. Read it again before deciding. To undo, send the reverse change using the new timestamp.

## Compare keywords

Pass `market` and `language` together to select a market. Use `device` and `location` to narrow the comparison to a device and place. For saved keyword lists, `difficultyMin` and `difficultyMax` set the inclusive difficulty range. These filters also apply to `GET /competitors/export`.

“Only you” covers measured results for tracked keywords and all pages of saved lists, including those beyond 10,000 rows. Your own hits never count towards a competitor. Each competitor gets its best position per keyword across its subdomains. Newly calculated daily totals follow the same rule. Earlier totals keep their exact host counts, so the transition can change figures without a ranking change.

For tracked keywords, use `competitors_get` with `view: "keywords"` and `relation: "onlyUs"`. The number in `relations.onlyUs` counts keywords where your site appears in the measured results and no confirmed competitor does. Subdomains count with their competitor. Use `intent` to filter by the saved search intent in `overview`, `topics`, `keywords` and `duel`. In rankings use `filter.intent`. Neither filter buys data.

For saved lists, choose `view: "gaps"` or `GET /keyword-gaps`. Set `kind` to `missing` (the default) for keywords only competitors rank for, `shared` for both, `weaker` when the best competitor leads or `stronger` when you lead.

With `kind: "exclusive"` you see keywords in your list that no selected competitor ranks for. Each row has your position in `own` and an empty `rivals` array. The position sort uses your position. This view ignores `minRivals`. It needs your saved ranking list and a complete list for every selected competitor in the same market. An excerpt of your own list proves only the keywords it contains.

When `intentCounts` is null, show a dash. `unavailable` gives the reason. With `no_rivals` there are no competitors. With `missing_list`, `unknown` names the websites without a list. With `partial_list`, look for incomplete competitor lists marked `whole: false` in `compared`. Filtering by intent without permission to see metrics returns `not_shared`.

In a duel, export tracked keywords for both domains and the selected period. Export additional keywords from purchased gap reports under **Gap** in the keyword comparison. Your competitor selection also applies to tasks created from those gaps. You need write access to an enabled Action Center.

The export includes verified matches as soon as you can compare at least one competitor. For `missing`, one gap report is enough. For `shared`, `weaker` and `stronger`, you need ranking lists for your website and at least one competitor. For “Only you” (`exclusive`), you need your list and complete lists for every selected competitor. If no comparison is possible, you get `conflict` (409) with the reason and no file.

The response names websites without lists in `missingLists`, even when the filter leaves zero rows. In REST and MCP this field is under `data`. For MCP use `exports_create` with `view: "file"` and `kind: "competitors.keyword_gaps"`.

Use `rivals` to select competitors, `search` for part of a phrase and `intents` for one or more search intents. `intentCounts` counts all filtered matches before paging by `informational`, `navigational`, `commercial`, `transactional` and `unknown`. Keep the filters and sort unchanged when requesting the next page.

With write access use `competitors_save` with `action: "gap_keywords"` or `POST /keyword-gaps/bulk`. Supply either `phrases` or a `filter` with optional `except`. Set `change` to `save`, `hide`, `show` or `task`. To restore hidden matches, use `hidden: true` in the filter. Tasks need evidence of a missing keyword. For a file use `GET /competitors/export` with `type` set to `keyword_gaps`, `keywords` or `duel` and the same filters.

## Missing data

Incomplete position groups leave the distribution open. The total keyword count remains visible. A gap without measured search volume returns `null`. A measured zero or a group with no gaps returns `0`.

Creating a task from a keyword gap requires write access to both Competitors and the Action Center. If either right is missing or the Action Center is disabled, the program receives `forbidden`. If both rights are present but the supplier agreement excludes this channel, it receives `not_shared`.

`unknown` names competitors without saved data for the comparison. They are neither ahead nor behind. Measured positions come from [rank tracking](rankings.md), traffic and links are estimates.

Bought lists reach a program only where the agreement with the data supplier covers it. Otherwise the answer says `not_shared`.

The competition view compares rankings in the selected market, language, device and optional location. A duel counts every measured keyword and labels the number of points drawn. Partial gap reports show how many results were saved. Hidden keywords, ignored referring domains and keywords you have since ranked for drop out of the list.

The comparison chart shows up to 18 completed months of domain history and 12 of link history by default. It shows fewer months if the supplier returns less data or your limit is lower.

You can request fresh figures after 14 days for your site, 30 days for another domain and 7 days for links. Monthly histories renew in the next calendar month. Open the purchase window to see age and price, select the reports and check the separate preview. Only confirming the maximum starts a purchase. You cannot pay twice for the same report on the same day.

Use `competitors_site_read` to export the comparison.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                             | Content                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET` and `POST /competitors`, `GET`, `PATCH` and `DELETE /competitors/{domain}` | List, add, look at, change and remove                                   |
| `POST /competitors/bulk`                                                         | Confirm, hide or remove several                                         |
| `GET /competitors/overview`, `/competitors/topics`, `/competitors/keywords`      | Side by side as a whole, by topic, by keyword                           |
| `GET /competitors/history`, `/competitors/{domain}/duel`                         | Months, two domains in detail                                           |
| `GET /keyword-gaps`, `POST /keyword-gaps/bulk`                                   | Compare keyword lists, save, hide, restore or create tasks              |
| `GET /link-gaps`, `POST /link-gaps/bulk`                                         | Missing linking domains, mark them                                      |
| `POST /link-gaps/tasks`                                                          | Tasks for missing linking domains                                       |
| `POST /competitors/previews`                                                     | Price of figures and gaps                                               |
| `GET /competitors/export`                                                        | Figures, months, gaps, topics, positions by keyword or a duel as a file |

## Deep analysis

Start with [one confirmed competitor](competitor-study.md). Programs need access to the underlying sources and the right for each operation. Analysis is free.

| Tool                          | Selection                                                                                       | Right   |
| ----------------------------- | ----------------------------------------------------------------------------------------------- | ------- |
| `competitors_get`             | `study_plan`, `study_list`, `study_detail`, `study_pages`, `study_notices`, `study_watch_state` | `read`  |
| `competitors_study`           | `start` reads public pages, `cancel` stops further requests                                     | `run`   |
| `competitors_save`            | `study_target` binds your page, `study_watch` and `study_seen` apply only to your notices       | `write` |
| `competitors_wording_preview` | Preview the cost of wording in one language with your own AI account                            | `buy`   |

At `/api/v1/sites/{siteId}/competitors/studies`, use GET with `host` for the list, `/{id}` for a run and `/{id}/pages` for its pages. Lists support `fields`, `cursor` and `limit`. For a long tool result, use the `section` and `offset` pairs from `remaining` with `study_detail` to read the rest. For GET `/plan` and `/watch`, pass `host`, `market`, `language`, `device`, `from`, `to` and any filters individually. GET `/notices` lists unread notices.

POST to the base path with `scope` containing `host`, `market`, `period` and `filter`, plus a new `requestId`. Reuse the ID when retrying delivery. For a new run with the previous selection include `repeatOf`. Other POST paths are `/{id}/cancel`, `/{id}/target` with `idea` and `page`, `/watch` with `scope` and `enabled`, `/{id}/seen` and `/{id}/wording-preview` with `language`.

To create a task, pass `ref` as `suggestion` to `actions_save` with `action: create`. To export, use `competitors.export` with `type: study` and `id`. Use the existing price previews for missing lists. Confirm purchases through `purchases_confirm`. Spending outside the owner’s mandate requires human approval. A program cannot expand its budget.
