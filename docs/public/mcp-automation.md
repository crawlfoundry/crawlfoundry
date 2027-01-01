# Schedules, runs, files and the trash through MCP and API

A [connected program](mcp.md) sees what runs by itself, sets up schedules and has you notified when something changes. It also follows running work, creates files and moves things to the trash. Only schedules that have something measured cost money, and you see their price first.

The connection needs permission to buy for schedules to see their limits, estimates and charges. This also applies to the calendar and monthly budget.

## Ask like this

- "Tell me when clicks from Google drop by more than 20 percent, or when the numbers stop coming in."
- "Check my rankings every week for at most 5 € a month and tell me when something drops by more than five places."
- "Keep search volume and click prices of my keywords current."
- "What runs by itself on my websites, what does it cost this month, and what failed last?"

## Tools

| Tool                | What it does                                                                                                        | Right    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- | -------- |
| `schedules_list`    | Schedules, their runs, calendar, cost, suggestions and possible recipients                                          | `read`   |
| `schedules_preview` | Shows what a schedule for rankings, keyword figures, backlinks or AI answers costs. Buys nothing                    | `buy`    |
| `schedules_save`    | `create` adds free schedules, `change` changes schedules and their alerts, `set_state` pauses and resumes up to 100 | `write`  |
| `schedules_run`     | Starts one extra run within the limits of the schedule                                                              | `run`    |
| `alerts_delete`     | Permanently deletes one alert                                                                                       | `delete` |
| `runs_get`          | State, progress, cost and result of crawls, orders, measurements, AI questions and agents                           | `read`   |
| `runs_cancel`       | Stops what was not sent yet                                                                                         | `run`    |
| `exports_create`    | Writes a whole list as CSV, Excel or JSON                                                                           | `read`   |
| `items_delete`      | Moves up to 100 things of one kind to the trash, with one result per thing                                          | `delete` |
| `items_restore`     | Lists the trash and brings things back within 30 days                                                               | `write`  |

Use `items_delete` with `kind: "automation.schedule"` and `ids` for schedules. Domain plans and grids with running measurements end without going to the trash (`ended`). Restore deleted grids with `items_restore` and `local.grid`.

The first six need their right in **Schedules**. For runs, files and the trash the right counts in the area of the thing: whoever may read only audits sees only audits here. A schedule shows its last result only to a connection that may read the area it measures.

For a domain check, `cancellable` tells you whether you can stop it from the run list. Your connection needs `run` in the area of that check.

Filter `runs_get` with `view: list` or `GET /runs` by `agentId` to see runs of one agent. Agent runs include this ID. Cost details still require permission.

To list runs started by your connection, pass the `id` from `sites_connection_read` as `connectionId` to `runs_get` with `view: list` or `runs_organization_read` with `view: organization_list`. You need read access to `sites` and the relevant area. Other and unknown IDs both return `not_found`, even for connections with the same name. If the connection or its permissions change, start again on the first page.

Use `origin` to filter by trigger (`manual`, `schedule` or `automatic`). Set `mine=true` to see only the connected user's jobs. Both filters also work on the organization list.

The dashboard counts an order with several parts once. A domain check without a website appears once in its organization. The order list and counters filter every kind by start time, including the start of the period and excluding the end. If a run changes while you open the list, the list refreshes automatically.

Tasks claimed through a connection appear even without an agent ID. Research costs require purchase rights. Writers with access to backlinks can also stop link checks started by others on that website.

Stopping a run holds back unsent work. Research charges cover answered requests only. Other orders follow the terms you confirmed. An unknown number of sent requests is left blank.

`runs_get` with `view: one` names the cost of a run. For market data, `chargedCents` shows the balance charge or budget usage in euro cents. Cloud uses the organization's balance and Connect uses the balance at Crawl Foundry. With your own provider account, budget usage is not an extra charge. `supplierUsd` is what a data provider bills your own account: `maximum` if it was fixed before, and `actual` once every receipt is there. It stays empty for people who may not buy.

## Free schedules

| `kind`           | What it does                                                                        |
| ---------------- | ----------------------------------------------------------------------------------- |
| `audit`          | Crawls the website                                                                  |
| `reports`        | Issues a report                                                                     |
| `search_console` | Evaluates the index checks of the pages you watch                                   |
| `watch`          | Looks at stored measurements every day and only reports. It does not measure itself |

`watch` can report fewer clicks or visits within seven days, a source that brings no new data, a local grid in which you are found less often, and tasks that wait for a person. It tells you once when something starts, and again only after it was over.

For a free website audit, use `schedules_save` or REST with `kind: "audit"`. For example, `"scope": {"mode":"list","maxPages":2,"urls":["/one","/two"],"assets":false}` checks only those two paths. Use at most 200 distinct local paths within the page limit. With `standard` or `sitemap`, use `include` and `exclude` instead, up to 20 folders each, with a page limit of at least two. The homepage remains the starting point. On changes, omitted fields stay as saved. Send an empty array to clear an existing filter or list when switching modes. Schedules cannot force scripts on every page or use `sample`. Invalid choices are refused before saving and before starting.

## Schedules that cost money

| `kind`          | What it buys                                                                              |
| --------------- | ----------------------------------------------------------------------------------------- |
| `rankings`      | The positions of the watched keywords, usually every week                                 |
| `keywords`      | Search volume and other figures again once bought values are too old, usually every month |
| `backlinks`     | The list of domains that link to the website                                              |
| `ai_visibility` | Answers of AI systems to the watched questions                                            |

Such a schedule is a purchase in two steps:

1. `schedules_preview` shows scope and dates and the most it can cost per run, per month and in total, with its end. Only `kind` is needed. The server chooses what nobody names, and `plan.chosen` lists it. Without a named end the schedule ends with the budget of the connection, otherwise after twelve months.
2. `purchases_confirm` sets it up. If the whole amount fits the [budget of the connection](mcp.md), it runs at once. Otherwise you get a link and approve it. After that nobody asks again until it ends.

The budget sees a schedule like this: every run counts as one purchase and has to fit the limit per purchase. The limit per month has to fit the budget for 30 days, and the whole amount what is left in total. A daily schedule for 45 € therefore starts without a question under a limit of 2 € per purchase, as long as the budget covers 45 €. If the balance does not cover all runs, `missingCents` says how much is missing. A run without balance is skipped. `runsPerMonth.planned` is the highest run count in a calendar month before the plan ends. `covered` counts how many the monthly limit pays for.

A website can have one active or paused keyword figures schedule per country selection and minimum age (`market` and `olderThanDays`). If you get `already_bought`, use `schedules_list` to find and edit the existing schedule. A different country or minimum age allows a second schedule.

`step` names the next tool after the preview. With `change_request`, `plan.problems` or `purchase.state` says what is missing. `nothing_to_measure` for `keywords` means that no figures were bought yet. Start with `keyword_data_preview` then.

Renaming, pausing, lowering limits and changing alerts always works with `schedules_save`. A schedule the connection set up itself can also be resumed and started early by it. Anything that could cost more, and resuming schedules of others, answers `use_schedules_preview`: the program then calls `schedules_preview` with `scheduleId` and confirms the new price. When a person resumes the schedule in the app, it is theirs and no longer uses the budget. A deleted schedule that a program brings back stays paused. If it costs money, it also needs a new preview and confirmation.

### Backlink alerts

Existing backlink schedules keep checking the same list until you approve a change. To cover a shortened list of referring domains, set `scope.lostLinks` to `true` in `schedules_preview`. For an existing schedule include its `scheduleId`. Check the rows and maximum price of each list in `plan.linkLists` and confirm with `purchases_confirm`. Set the option to `false` to turn it off.

The run reserves both lists against the per-run, monthly and total limits. If only one fits, neither is ordered. Lists already available for the same day are reused for free. A complete first list releases the second reservation. Only a shortened first list triggers a request for lost links.

If the remaining total cannot cover the next purchase, the schedule pauses and you get a notice even if an order is still open. To resume, call `schedules_preview` with your `scheduleId` and `resume` set to `true`. Review the total and confirm it again. If you turn off the loss list after it was ordered, both delivered lists and their costs remain in the run history.

Use `links_lost` for losses or `links_gained` for gains. Set the minimum domain count in `value`. Each referring domain counts once. It needs authority of at least 30, a spam score below 60 and more than just nofollow links. Gains require two complete lists.

A missing loss list leaves the last usable comparison date in place. After a complete domain list, losses dated after that day count even in the first excerpt. Domains still in the current referring list are excluded. Both lists can omit domains. The completion message flags shortened or missing lists and unavailable comparisons. See [how lists are compared](domain-overview.md).

Use `automation_site_read` or `GET /orders/attention` on the website to check missing orders and known charges. Check `outage` and the reasons in `groups`. If a receipt is missing, check the original order before placing another one.

## Files

Use `exports_create` with `view: kinds` to list exports. Add `kind` for the filter fields. Use `view: file` to create the file. The default period is three months. The returned `url` works for 24 hours for the signed-in person behind the connection or the same REST key. Purchased data requires [export permission](market-export.md).

To see all permitted websites, use `automation_organization_read` with `view: organization_list`, `organization_calendar` or `organization_budget`. Use `automation_organization_write` to change their schedule status. For a single website, use `automation_site_write` with `action: schedules_pause`, `schedules_resume`, `alerts_add` or `alerts_change`. Use `automation_site_delete` to delete a schedule.

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                                 | Content                                             |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `GET`, `POST` and `DELETE /schedules`, `GET` and `PATCH /schedules/{scheduleId}`                     | List, add, delete, read and change                  |
| `POST /schedules/preview`, then `POST /purchases`                                                    | Show the price of a paid schedule, then set it up   |
| `POST /schedules/state`, `POST /schedules/{scheduleId}/pause`, `POST /schedules/{scheduleId}/resume` | Pause and resume, many or one                       |
| `GET` and `POST /schedules/{scheduleId}/runs`                                                        | Past runs, start one now                            |
| `POST /schedules/{scheduleId}/alerts`, `PATCH` and `DELETE …/alerts/{alertId}`                       | Alerts                                              |
| `GET /schedules/calendar`, `/schedules/budget`, `/schedules/recommendations`                         | Dates, cost per month, suggestions                  |
| `GET /notification-recipients`                                                                       | People who can be notified                          |
| `GET /runs`, `/runs/{runId}`, `POST /runs/{runId}/cancel`                                            | Follow and stop runs                                |
| `POST /exports`, `GET /exports/kinds`, `GET /exports/{id}`                                           | Create a file, what can be exported, fetch the file |
| `GET` and `POST /trash`, `GET /trash/summary`, `POST /trash/restore`                                 | Trash, what lies there by area and by whom          |

Under `/api/v1/organizations/{organizationId}`, use `GET /schedules`, `GET /schedules/calendar`, `GET /schedules/budget`, `POST /schedules/state` and `POST /exports`. Only authorized websites of the selected client count. For a connection covering multiple clients, [choose a website](mcp-sites.md) with `?site=…`.

At the same base, use `GET /runs` for the list and `GET /runs/{runId}` for one run. In MCP use `runs_organization_read` with `view: organization_list` or `view: organization_get`. To request a stop, use `POST /runs/{runId}/cancel` or `runs_organization_run` with `runId`.

`GET /runs/{runId}` with `waitSeconds` of up to 25 answers as soon as the run ends. Otherwise `next.afterSeconds` says when asking again is worth it.
