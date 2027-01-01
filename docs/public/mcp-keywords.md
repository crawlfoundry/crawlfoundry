# Keywords through MCP and API

[Google questions in keyword research](keyword-discovery.md#find-questions) show searches on Google. AI searches are queries a model uses when answering.

When adding keywords, omitted device and location use the website defaults. `both` saves one keyword per device. Use `location: null` for nationwide searches. The next ranking preview uses the configured depth unless you specify another one. Existing keywords, schedules and confirmed purchases stay unchanged.

A [connected program](mcp.md) reads the saved keywords of a website, finds what is worth work and keeps lists, status and notes up to date. Reading and changing cost nothing. For missing figures `keyword_data_preview` names the price before anything is bought.

In `keywords_list`, the `rows` and `details` views can show `serpLinks`, averages for the top ten results. `links` counts links and `domains` referring domains. When available, `follow` counts follow links and `rank` and `domainRank` give page and domain strength on a scale from 0 to 1,000. `additionalIntents` lists other search intents, including `local`. Filters still use the main `intent`. Missing fields mean unknown.

Use `filter.question=true` in `keywords_list` for questions and `false` for other keywords. Use `{"field":"question","operator":"yes"}` or `no` in smart lists. Exports use `question`.

Use `keywords_save` with `action=from_questions` or `POST /api/v1/sites/{siteId}/keywords/from-questions` to save 1 to 200 watched `promptIds` for free. Set `list` to a new or existing manual list name or omit it to leave memberships unchanged. Requires AI visibility `read` and keywords `write`. `saved` includes reused keywords. `refused` names each `promptId` and `reason`, including `too_long` above 180 characters. With both read rights, `details` includes a matching `question` with `id` and `lists`.

For an AI overview in the latest measurement use `filter.serp` with `{"type":"ai_overview","present":true}`. Set `present` to `false` for a confirmed absence. Neither choice includes unknown or unmeasured results.

## Ask like this

- "Which pages should I revise first?"
- "Show me keywords on positions 8 to 20 with more than 200 searches and put them on a list."
- "How did we develop for _garden shed_ since January?"

## Tools

| Tool                  | What it does                                                                                                                                                                                                                                                                                           | Right   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `keywords_list`       | `chances` names what is worth work now, `rows` the keywords by filter, `summary` totals and open work, `overlaps` pages that compete, `groups` topics and lists. `details` and `history` show one keyword by its phrase or ID with figures, note and course, `lookup` which phrases are already stored | `read`  |
| `keywords_save`       | Adds up to 200 keywords, changes one or many, stores own measurements                                                                                                                                                                                                                                  | `write` |
| `keyword_groups_list` | Lists, tags, topics, status and saved views                                                                                                                                                                                                                                                            | `read`  |
| `keyword_groups_save` | Adds and changes them, renames topics                                                                                                                                                                                                                                                                  | `write` |

For `keywords_list` use `filter.listId` with the list ID from `keyword_groups_list` or `filter.list` with its name. For watched keywords with history use `rankings_preview`.

`write` does not decide which keywords are watched. Watched keywords are measured by a paid schedule, so that has a right of its own. A keyword that a program brings back from the trash is not watched either.

A topic exists as soon as a keyword has it. Tags and topics can be deleted and restored for 30 days. Their keywords get them back. A keyword that has another topic by now keeps the new one.

A tag gets onto keywords with `tag` in `keywords_save`. If the tag is new, it is created on the way. `keyword_groups_save` with `tag_add` only creates an empty tag, no keyword has it yet.

`search` finds part of a keyword. It stands beside `filter`, as in every other tool.

## Bought figures

Search volume, difficulty and positions come from a data supplier. A program sees them only if the agreement with the supplier covers programs. Otherwise the fields are `null` and `missing` says `not_shared`. In the app you always see them. Operators find the setting in [exports of bought data](market-export.md).

`keyword_data_preview` names the price for saved keywords or for any `phrases`. New phrases need no step before. They become keywords with the purchase, the preview saves nothing. `newKeywords` says how many that are. For this a program also needs `write` for keywords.

With a [second data provider](providers.md#connected-programs) the preview can hold an item `second_source`: figures from SE Ranking for keywords without a search volume, or for all of them where SE Ranking comes first. One confirmation buys both items, the budget counts both, and `runs` names one run for each. The price of the second item covers the gaps that may remain. Only those that do are bought. If SE Ranking comes first and programs may not use it, the preview is refused with `not_shared` and buys nothing.

For a keyword, use `keywords_site_read` with `view: results` or `moves`. Choose `target_pages` for target pages or `export` for a file. To delete a keyword, use `keywords_site_delete` with `action: delete`. To restore it, use `keywords_site_write` with `action: restore`. For lists, use `list_delete` or `list_restore`. The same pattern applies to `tag`, `topic` and `view`.

In `keywords_site_delete`, choose `action: tag_delete`, `topic_delete` or `view_delete`. To undo, use `keywords_site_write` with `tag_restore`, `topic_restore` or `view_restore`. Use `tagId`, `topic` or `viewId` respectively.

## REST paths

Use `keyword_groups_list` with `view: preview` or `POST /keywords/lists/preview` to preview a list. Then use `keyword_groups_save`. Set `action` to `list_add`, `tag_add` or `view_add` to create an item. Use `list_change`, `tag_change` or `view_change` to edit it. Use `topic_rename` to rename a topic and `stages_save` to save stages.

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                                | Content                                                                                               |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET` and `POST /keywords`, `GET` and `PATCH /keywords/{keywordId}`                                 | Find, add, read and change keywords                                                                   |
| `POST /keywords/bulk`, `/keywords/lookup`                                                           | Change several, find out which phrases exist                                                          |
| `GET /keywords/insights/…`                                                                          | `chances`, `summary`, `overlaps`, `groups`, `spread`, `scatter`, `matrix`, `opportunities`, `compare` |
| `GET /keywords/{keywordId}/history`, `/keywords/{keywordId}/results`, `/keywords/{keywordId}/moves` | Course, stored result page and what moved on it                                                       |
| `POST /keywords/{keywordId}/readings`                                                               | Store an own measurement                                                                              |
| `GET /keywords/target-pages`                                                                        | Planned pages with their keywords                                                                     |
| `GET` and `POST` · `/keywords/lists`, `/keywords/tags`, `/keywords/views`                           | Lists, tags and saved views                                                                           |
| `PATCH /keywords/lists/{listId}`, `PATCH /keywords/tags/{tagId}`, `PATCH /keywords/views/{viewId}`  | Edit an item                                                                                          |
| `GET /keywords/topics`, `PATCH /keywords/topics`, `GET /keywords/stages`                            | Topics and stages                                                                                     |
| `PUT /keywords/stages`                                                                              | Save stages                                                                                           |
| `DELETE /keywords/{keywordId}` and `POST …/restore`, the same for lists, tags and views             | Trash for 30 days and back                                                                            |
| `DELETE /keywords/topics?topic=…` and `POST /keywords/topics/restore`                               | Delete a topic and bring it back                                                                      |
| `GET /keywords/export`                                                                              | A selection as CSV, Excel or JSON                                                                     |

In place of `{keywordId}` you can write the phrase. If it is stored for several countries or devices, the answer names them. Wide lists answer a short selection of columns, enough for most questions. With `fields` you name the columns yourself, such as `phrase,cpc,lists`, and `all` answers every one.

## AI requests, estimated

`keywords_list` and `GET /keywords` return `aiRequests` with `estimate`, `engine` and `observedAt` in milliseconds. Use `filter.aiRequestsMin` and `filter.aiRequestsMax` for an inclusive range. Missing values are excluded. Zero counts. The brief response includes `aiRequests` without `fields`. For `null`, request `aiRequestsReason` in `fields`. `unknown` means no measurement is available and `not_reported` means the answer had no figure. Exports include the estimate and month. Reading never makes a purchase.
