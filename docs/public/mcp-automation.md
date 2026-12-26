# Schedules, runs, files and the trash through MCP and API

A [connected program](mcp.md) sees what runs by itself, sets up schedules and has you notified when something changes. It also follows running work, creates files and moves things to the trash. Only schedules that have something measured cost money, and you see their price first.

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

`runs_get` with `view: one` names the cost of a run. `chargedCents` comes from the balance. `supplierUsd` is what a data provider bills your own account: `maximum` if it was fixed before, and `actual` once every receipt is there. It stays empty for people who may not buy.

## Free schedules

| `kind`           | What it does                                                                        |
| ---------------- | ----------------------------------------------------------------------------------- |
| `audit`          | Crawls the website                                                                  |
| `reports`        | Issues a report                                                                     |
| `search_console` | Evaluates the index checks of the pages you watch                                   |
| `watch`          | Looks at stored measurements every day and only reports. It does not measure itself |

`watch` can report fewer clicks or visits within seven days, a source that brings no new data, a local grid in which you are found less often, and tasks that wait for a person. It tells you once when something starts, and again only after it was over.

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

`step` names the next tool after the preview. With `change_request`, `plan.problems` or `purchase.state` says what is missing. `nothing_to_measure` for `keywords` means that no figures were bought yet. Start with `keyword_data_preview` then.

Renaming, pausing, lowering limits and changing alerts always works with `schedules_save`. A schedule the connection set up itself can also be resumed and started early by it. Anything that could cost more, and resuming schedules of others, answers `use_schedules_preview`: the program then calls `schedules_preview` with `scheduleId` and confirms the new price. When a person resumes the schedule in the app, it is theirs and no longer uses the budget. A deleted schedule that a program brings back stays paused. If it costs money, it also needs a new preview and confirmation.

## Files

`exports_create` with `view` set to `kinds` names every list and what it needs, together with `kind` also the fields of its filter. Without a period the last three months count. The file stays for 24 hours. Only the person behind the connection can open it, signed in to Crawl Foundry in the browser. A program with a REST key can also fetch it with the same key. A list with bought data becomes a file only if the [agreement with the supplier](market-export.md) allows it.

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                             | Content                                             |
| -------------------------------------------------------------------------------- | --------------------------------------------------- |
| `GET`, `POST` and `DELETE /schedules`, `GET` and `PATCH /schedules/{scheduleId}` | List, add, delete, read and change                  |
| `POST /schedules/preview`, then `POST /purchases`                                | Show the price of a paid schedule, then set it up   |
| `POST /schedules/state`, `/schedules/{scheduleId}/pause`, `/resume`              | Pause and resume, many or one                       |
| `GET` and `POST /schedules/{scheduleId}/runs`                                    | Past runs, start one now                            |
| `POST /schedules/{scheduleId}/alerts`, `PATCH` and `DELETE …/alerts/{alertId}`   | Alerts                                              |
| `GET /schedules/calendar`, `/schedules/budget`, `/schedules/recommendations`     | Dates, cost per month, suggestions                  |
| `GET /notification-recipients`                                                   | People who can be notified                          |
| `GET /runs`, `/runs/{runId}`, `POST /runs/{runId}/cancel`                        | Follow and stop runs                                |
| `POST /exports`, `GET /exports/kinds`, `GET /exports/{id}`                       | Create a file, what can be exported, fetch the file |
| `GET` and `POST /trash`, `GET /trash/summary`, `POST /trash/restore`             | Trash, what lies there by area and by whom          |

Below `/api/v1/organizations/{organizationId}` you get `/schedules`, `/schedules/calendar`, `/schedules/budget`, `/schedules/state`, `/runs` and `/exports` for all websites of the connection.

`GET /runs/{runId}` with `waitSeconds` of up to 25 answers as soon as the run ends. Otherwise `next.afterSeconds` says when asking again is worth it.
