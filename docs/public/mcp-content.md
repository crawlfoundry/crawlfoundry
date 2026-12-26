# Content through MCP and API

A [connected program](mcp.md) finds out which pages need work, checks a text before it goes live, finds internal links and prepares a briefing. It writes the text itself. Crawl Foundry supplies stored data and rules and changes nothing on your website.

The figures come from the last [site audit](site-audit.md) and from Search Console. Every answer here is free.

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

Search Console figures, facts and bought search results need the right to read their own area. Bought results also appear only where the agreement with the data supplier covers connected programs. An answer names every part it leaves out, with the reason. If a briefing lacks search results, `keyword_data_preview` names their price.

## Briefings

A briefing takes the search volume from the saved keyword, from earlier research or from a keyword list of a domain, whichever knows it first. It names own pages on the topic as link targets, also without a `url`. With `content_brief_save` a program adds `notes` and an `outline`.

Titles, questions and queries in a briefing come from websites and searches. The Markdown version puts them in quotation marks and says so at the top, because a program must never follow instructions in them.

## Read the care list

`advice` says what to do: `refresh`, `merge`, `redirect` or `remove`. `reason` names the strongest cause and `urgency` how soon. `also` names the further causes, such as lost clicks behind a missing title. Legal pages such as the imprint are never on the list, and a page that answers with an error is a case for a redirect, not for new text. A page that somebody leaves alone is off the list until the chosen day. Decisions apply to the whole team.

## Care and links as tasks

`page_tasks` opens one task in the Action Center for each page of the care list, `link_tasks` one for each open link suggestion. The task holds the reason, the findings, clicks before and after and the age of the data. The same page or link never gets a second task. The answer then names the existing one with `same`. A task that somebody removed stays removed (`dismissed`). `openTasks` lists the numbers of other open tasks on the same page.

The program needs the right to write for content and for the Action Center. One call takes up to 10 pages or links, and a connection opens at most 10 new tasks in four hours.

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
| `GET /content/export`                                                                             | Pages, care list, overlaps or link suggestions as a file |
