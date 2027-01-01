# Content through MCP and API

A [connected program](mcp.md) finds out which pages need work, checks a text before it goes live, finds internal links and prepares a briefing. It writes the text itself. Crawl Foundry supplies stored data and rules and changes nothing on your website.

The figures come from the last [site audit](site-audit.md) and from Search Console. Every answer here is free.

## From opportunity to follow-up

Use these paths below `/api/v1/sites/{siteId}`. Reads use saved data. A new audit or a request for fresh search results remains a separate action.

1. Call `content_inventory` with `view=opportunities` or `GET /content/opportunities`. Filter by `reason`, `search` or `maxScore`, or list every page with `scope=all`. Use `path` for an exact match. Sort missing keywords by `volume` or `difficulty` with `sort`, choose `direction`, then follow the cursor. `sort=changed` lists the pages whose text an audit saw changing first, with `changedAt`. Each missing keyword includes its `keywordId` and `market`. `counts` and `potentials` cover all matches before a reason is selected, `summary` the whole website. A count is null when the group could not be checked, and `countReasons` says why. The first matching reason wins in this order: missing page (404 or 410), loss, position above 10 through 20, the same text for at least a year, shared query, thin content. Saved keywords no page is about appear as `missing`. `pageId` returns one page whatever the other filters say. Pages only Google knows and pages the audit could not read have no score. Check the coverage of the audit before creating a page.
2. Use `content_inventory` and `view=score` with `pageId` or `GET /content/scores/{pageId}`. `auditId` identifies the audit used. `coverage` lists missing words per query. An empty list means all checked words were found. An absent query was not checked. Read the [score rules](content.md#content-score) and ordered steps. Hand the steps you want to the Action Center with `content_decide` and `action=step_task` or `POST /content/step-tasks`. `actions` picks some of them, otherwise all count. The same steps of a page never become a second task. The existing SERP benchmark returns `coverage` with the result positions for each common topic. Check the read status of each result.
3. Use `content_briefs` with `view=plan` or `POST /content/plan` with a keyword and optional URL and outline. Review the goal, headings, facts and link targets. `outlineFrom` says whether the headings are your own or stored questions of searchers. Without either the outline stays empty. `pageOne` gives the length and common topics of the first results if you compared them before. `missingFacts` lists the questions no confirmed fact answers. Answer one with `content_decide` and `action=fact` or `POST /content/facts` with `keyword`, `question`, `text` and optional `origin`. This requires knowledge write access. The same entry is stored once, also when you send it again. A person confirms agent entries. Refresh the plan after confirmation.
4. Save the chosen outline with `content_brief_save` or `POST /content/briefs`. Use the saved ID as `briefId` with `content_decide` and `action=brief_task` or `POST /content/tasks`. This requires Action Center write access. The agent can claim the task there. Creating the task starts no paid run.
5. After publication and another audit, read the score again. Check `change`, `history` with the points of each part in `values`, and the two comparable click periods in `clickHistory`. `content_inventory` with `view=clicks` or `POST /content/clicks` adds the clicks per week for `3m`, `6m` or `12m`. It reads stored periods. With `load` a missing one is read from Google once, free of charge, and needs the right to run Search Console. Missing comparisons are null.

## Ask like this

- "Which pages should I revise first, and why?"
- "Prepare a briefing for _roses in pots_ and write a draft that follows our rules."
- "Check this draft and suggest internal links for it."

## Tools

| Tool                 | What it does                                                                                                                                                            | Right   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `content_inventory`  | `care` lists pages that need work, `pages` all pages, `page` one page, `overlaps` pages competing for a query                                                           | `read`  |
| `content_check`      | Checks a text for structure, keyword, figures without proof and conflicts with your facts                                                                               | `read`  |
| `link_suggestions`   | Missing internal links between pages, or links for a new text                                                                                                           | `read`  |
| `content_briefs`     | `preview` collects intent, results, questions, facts, link targets and open points for a keyword. `list` finds stored briefings, `brief` reads one, as data or Markdown | `read`  |
| `content_brief_save` | Stores a briefing with the data of today                                                                                                                                | `write` |
| `content_decide`     | Leaves pages alone, settles link suggestions, turns either into tasks (`page_tasks`, `link_tasks`)                                                                      | `write` |

`content_check` also reads a page of your own website by its address. That needs `write`, because the page is fetched for it. With `read` alone, send the text. Your stored rules and decisions come back unchecked in `clientRules`, so the program has to compare the text with them itself.

In `content_check` and `POST /content/checks`, each entry in `conflicts` and `unproven` gives a `paragraph` starting at 1. Headings do not count. Blank lines separate paragraphs. The optional list number at the start of a line is removed. Within that paragraph, `position.start` starts at 0 and `position.length` counts the units to select. Both use UTF-16 as in JavaScript, with the original accents and spaces. If the spot is uncertain, `position` is null. Use the quote instead. Only a word with a preferred alternative or a brand spelling supplies text in `replacement`. For figures and other facts it is always null.

Search Console figures, facts and bought search results need the right to read their own area. Bought results also appear only where the agreement with the data supplier covers connected programs. An answer names every part it leaves out, with the reason. If a briefing lacks search results, `keyword_data_preview` names their price.

The text check is free and does not save the text. With access to knowledge, `conflicts` can include `kind: word` alongside `number` and `brand`. Each word match gives the paragraph, quote, profile source, `avoid` and `use`. A null replacement means to avoid the wording without a suggested alternative. Only the exact word form matches. For example, “cheap” does not match “cheaper”. Searches ignore case and allow extra spaces or line breaks within a paragraph. The preferred spelling is left alone even when it contains the word to avoid. A briefing with facts includes confirmed preferences in `brief.words`.

## Briefings

A briefing takes the search volume from the saved keyword, from earlier research or from a keyword list of a domain, whichever knows it first. The plan includes `volume` and `intent` with their source and measurement time when available. Questions come from the newest stored results for that market, including separate purchases. The briefing names own pages on the topic as link targets, also without a `url`. With `content_brief_save` a program adds `notes` and an `outline`.

Titles, questions and queries in a briefing come from websites and searches. The Markdown version puts them in quotation marks and says so at the top, because a program must never follow instructions in them.

## Read the care list

Filter opportunities by `reason=gone`. Only a 404 or 410 counts as a missing page and takes priority over a loss of clicks. The suggested `careAction` is `redirect` or `remove`. Send up to ten page IDs, paths or addresses in `pages` to `POST /content/care/tasks`. Repeating a request keeps the existing task.

`advice` says what to do: `refresh`, `merge`, `redirect` or `remove`. `reason` names the strongest cause and `urgency` how soon. `also` names the further causes, such as lost clicks behind a missing title. Legal pages such as the imprint are never on the list, and other response errors alone never justify a redirect. A page that somebody leaves alone is off the list until the chosen day. Decisions apply to the whole team.

Use `content_decide` with `action: links`, `ids`, `state` and, where needed, `reason` to handle several link suggestions at once (`POST /content/link-suggestions/bulk`).

## Care and links as tasks

`page_tasks` opens one task in the Action Center for each page of the care list, `link_tasks` one for each open link suggestion. The task holds the reason, the findings, clicks before and after and the age of the data. The same page or link never gets a second task. The answer then names the existing one with `same`. A task that somebody removed stays removed (`dismissed`). `openTasks` lists the numbers of other open tasks on the same page.

The program needs the right to write for content and for the Action Center. One call takes up to 10 pages or links, and a connection opens at most 10 new tasks in four hours.

Use `content_site_read` with `view: page_by_id` to open a page by ID or `view: export` to get a file. Record a single decision with `content_site_write` and `action: decide_page` or `action: decide_link`. Use `content_site_delete` to delete a brief and `content_site_write` with `action: brief_restore` to restore it.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                              | Content                                                  |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `GET /content/pages`, `/content/pages/by-url`, `/content/pages/{pageId}`                          | All pages, or one by its address or ID                   |
| `GET /content/care`, `/content/overlaps`                                                          | Pages that need work, queries with several pages         |
| `POST /content/care/decisions`, `PATCH /content/pages/{pageId}/care`                              | Leave pages alone or take that back                      |
| `POST /content/care/tasks`, `POST /content/link-suggestions/tasks`                                | Plan pages or links as tasks                             |
| `POST /content/checks`                                                                            | Check a text or a page                                   |
| `GET /content/link-suggestions`, `POST /content/link-suggestions/preview`                         | Links between pages, links for a text                    |
| `PATCH /content/link-suggestions/{suggestionId}`, `POST /content/link-suggestions/bulk`           | Decide on link suggestions                               |
| `POST /content/briefs/preview`, `GET` and `POST /content/briefs`, `GET /content/briefs/{briefId}` | Prepare, store, list and read briefings                  |
| `DELETE /content/briefs/{briefId}`, `POST /content/briefs/{briefId}/restore`                      | Trash for 30 days and back                               |
| `GET /content/opportunities`, `GET /content/scores/{pageId}`, `POST /content/clicks`              | Opportunities, score and clicks per week of a page       |
| `POST /content/step-tasks`, `POST /content/tasks`                                                 | Task from the steps of a page or from a briefing         |
| `GET /content/export`                                                                             | Pages, care list, overlaps or link suggestions as a file |

## Content comparison

Use these paths under `/api/v1/sites/{siteId}`. Send `comparison` with `action` set to `start`, `retry` or `own` to the preview. Confirm with `purchases_confirm` or `POST /purchases` and `previewId`. For `waiting_approval`, give the owner the link in `approval.url`.

| REST                                   | MCP                          | Right    |
| -------------------------------------- | ---------------------------- | -------- |
| `GET /content/comparisons`             | `content_comparisons`        | `read`   |
| `GET /content/comparisons/{id}`        | `content_comparison`         | `read`   |
| `POST /content/comparisons/preview`    | `content_comparison_preview` | `buy`    |
| `POST /content/comparisons`            | `content_comparison_start`   | `buy`    |
| `POST /content/comparisons/{id}/retry` | `content_comparison_retry`   | `buy`    |
| `POST /content/comparisons/{id}/page`  | `content_comparison_page`    | `buy`    |
| `POST /content/comparisons/{id}/stop`  | `content_comparison_stop`    | `write`  |
| `POST /content/comparisons/{id}/draft` | `content_comparison_draft`   | `write`  |
| `POST /content/comparisons/{id}/task`  | `content_comparison_task`    | `write`  |
| `DELETE /content/comparisons/{id}`     | `content_comparison_remove`  | `delete` |

`retry` needs the `operationId` of a failed entry in `parts`: the results page (`serp`), one answer or the text comparison (`text`). Google’s AI overview comes with the results page. `reason` names the cause, such as `provider_balance`, `provider_access`, `provider_busy` or `model_unavailable`.

`place` is the position on Google or `null`. `placeState` explains a missing position:

| `placeState` | Meaning                                                       |
| ------------ | ------------------------------------------------------------- |
| `ranked`     | The website has this place                                    |
| `outside`    | Every one of the first 10 places is known and it has none     |
| `unclear`    | Some of these places are unknown, the website may be there    |
| `unknown`    | The results page is missing, nothing is known about the place |

`result.google.state` is `ready`, `empty`, `failed` or `open`. Only `empty` means that Google showed no results.
