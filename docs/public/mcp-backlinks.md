# Backlinks through MCP and API

A [connected program](mcp.md) reads who links to a domain, what came and went, and checks for free whether saved links still exist. It also reads link reports of the Search Console and takes over checks of other domains.

## Ask like this

- "Which strong links did we lose this quarter, and do the others still stand?"
- "Which of our pages have links but answer with an error?"
- "Take the check of example.com over into this website."

## Tools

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

## Buying

A preview lists every item with its price and what is already there for free. `purchases_confirm` buys exactly that within [the budget](mcp.md#budget-and-purchases) or asks you. Confirming twice never buys twice.

## Links from the second data provider

`second_source` shows the profile, links, domains, anchors and months from SE Ranking. `part` chooses one list and `skip` continues it. `skipped` counts rows that arrived unreadable or twice. `alsoFirst` says that your main data already holds the same link. `inlinkRank` runs from 0 to 100 on the scale of SE Ranking and cannot be compared with the rank of the main data. This data is bought in the app only.

## Results of a link check

| Result    | Meaning                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `present` | The link stands as saved                                                                                                                                           |
| `changed` | It has another target, another text or another follow attribute                                                                                                    |
| `gone`    | The page no longer has the link, or it no longer exists                                                                                                            |
| `unknown` | Nobody knows. With the reason `incomplete` the saved address lacks its part after the question mark, so the check may have seen another page. Look at it yourself. |

## Checks of other domains

Checks belong to the organization. A program sees those of the website it is connected to, and those of the organization that belong to its client. A check belongs to a client when you choose one before starting it, or as soon as it is taken over into one of its websites. All others stay invisible to programs.

## REST paths

Paths are below `/api/v1/sites/{siteId}`. Those with `/domain-checks` also exist below `/api/v1/organizations/{organizationId}`, except taking over and the file.

| Path                                                                                                                       | Content                                 |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `GET /backlinks/overview`, `/history`, `/composition`                                                                      | Profile now, over time, by kind         |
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
