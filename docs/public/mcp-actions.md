# Action Center through MCP and API

A [connected program](mcp.md) such as Claude Code, Codex or Gemini CLI works through your tasks. You need no agent in Crawl Foundry for this. You see every step in the app, and you approve every result there yourself. A program can never approve its own results.

Reading, claiming, reporting and handing in cost nothing.

What another program or an agent wrote into a task is no order for your program yet. It gets the text marked as a proposal until you press **Confirm the task**, name somebody as responsible or start the task in the app. An assignment by a program confirms nothing. What you write yourself counts at once.

## Ask like this

- "Work through my tasks."
- "What waits for my approval?"
- "What did the changes of the last months bring?"

With the first sentence the program reads the skill `crawlfoundry-tasks` through `seo_knowledge` and follows the steps below. In Claude Code you can also save it in your project as `.claude/skills/crawlfoundry-tasks/SKILL.md`.

## Steps

1. **Find.** `actions_list` with `free: true` shows what is open, the most urgent first with `sort: "-priority"`.
2. **Claim.** `actions_work` with `action: claim` takes a task so nobody works on it twice, and returns goal, evidence and instructions. At most 10 at a time. A claim ends after one hour, every report extends it.
3. **Report and ask.** `note` writes a status, `question` asks you something. You answer in the app, the program reads the answer under `news`.
4. **Hand in.** `submit` hands in the result: steps, changed files, a pull request, research or the note that something is live already.
5. **Decide.** You approve in the app or send an instruction. Then the task is free again and the program improves it.
6. **Carry out.** After the approval the program reports with `kind: implemented` that the change is live. The next crawl checks it. `next` then suggests [reporting the pages to search engines](index-now.md#report).

## Tools

Use `actions_list` with `view: pages` and `text`, or `GET /tasks/page-suggestions?text=roses`. With access to the latest audit, `pages` returns up to three page addresses that match whole words in the task. Pages matching more distinct words come first, even on large sites. Without audit access, `pages` is empty and `missing` lists `pages` with reason `no_right`. This lookup uses no AI and creates no task.

| Tool           | What it does                                                                                                                                                                                                        | Right   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `actions_list` | Tasks, suggestions, own claims and changes on their way to the website                                                                                                                                              | `read`  |
| `actions_get`  | One task with everything to work on it, its steps, results and the project. `impact` shows its clicks 28 days before and after, `impact_website` those of all changes of a period, `reports` their way to the index | `read`  |
| `actions_work` | `claim` a task or `release` it, `note` and `question`, `link` and `unlink` a document or list, `submit` a result or `withdraw` it                                                                                   | `write` |
| `actions_save` | Create, change, restore and check tasks                                                                                                                                                                             | `write` |
| `agents_list`  | Agents of Crawl Foundry with runs, schedule and models                                                                                                                                                              | `read`  |
| `agents_save`  | Add a paused agent, change pace, instructions and state                                                                                                                                                             | `write` |

For `create`, the optional `subject` takes 2–20 lowercase letters a–z, a colon and 1–200 non-whitespace characters, e.g. `astra:grills-404`.

Remove things with `items_delete` and `actions.task` or `actions.agent`. Both stay in the trash for 30 days. A connection creates at most 10 new tasks in four hours.

`suggestions` also names pages that cannot be reached and pages without a title from the newest audit. A task from an audit finding gets a title people understand, in the language of the website.

The same matter stays one task. Once it is done, `measuredAt` opens the next one: when the data behind it was read after the change, and the impact is measured or 28 days are over. The new task names the earlier one under `previous`. What you removed stays removed.

Only the signed-in operator sees provider account failures in agent runs and operator notices in the activity log. Other readers see `payer`, including owners and administrators. Connections also receive `payer` through `runs_get` and `GET /runs`, even when the operator created the connection.

You confirm a higher budget, another model, the schedule and the start of an agent in the app. When a task rests on bought data that may only be shown in the app, the finding is left out and `missing` names the reason `not_shared`.

Manual and scheduled starts share a per-run ceiling of €3 for watchers and €5 for the other roles. Lower task and spending limits still apply. An agent paused for its monthly budget (`pausedBy` set to `budget`) resumes at the start of the next UTC month. `budgetPauseUntil` gives that time in UTC. If you manage agents, choose **Change budget** in the actions column to raise the monthly budget sooner. A manual pause (`user`) stays in place. If you archive a website or organization, you must resume agents on a budget pause yourself after restoring it.

## REST paths

All paths are below `/api/v1/sites/{siteId}`. `{taskId}` is the number in the app or the ID.

| Path                                                                               | Content                                                |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `GET /tasks`, `/tasks/suggestions`, `/tasks/claims`, `/tasks/export`               | Tasks, suggestions, own claims, file                   |
| `GET /tasks/{taskId}`, `…/events`, `…/results`, `…/impact`                         | One task, steps, results, impact                       |
| `GET /tasks/{taskId}/files`, `…/files/content`                                     | Files of the project you may change for a claimed task |
| `POST /tasks`, `PATCH /tasks/{taskId}`, `DELETE /tasks/{taskId}`, `POST …/restore` | Create, change, remove, restore                        |
| `POST /tasks/bulk`, `/tasks/bulk/delete`                                           | Up to 100 tasks at once                                |
| `POST /tasks/claims`, `PATCH` and `DELETE /tasks/claims/{taskId}`                  | Claim, report and extend, give back                    |
| `POST /tasks/{taskId}/questions`, `…/instructions`, `…/links`, `…/checks`          | Ask, instruct, link, check                             |
| `DELETE /tasks/{taskId}/links/{linkId}`                                            | Remove a link                                          |
| `POST /tasks/{taskId}/results`, `DELETE …/results/{resultId}`                      | Hand in a result, take it back                         |
| `PATCH /tasks/{taskId}/impact`                                                     | Change measured pages, end the measurement             |
| `GET /changes`, `/changes/{taskId}`, `/repository`                                 | Changes on their way to the website, project           |
| `GET /impact`, `/impact/export`                                                    | Impact of all work, as a file                          |
| `GET /impact/reports`                                                              | Reports to search engines and the state at Google      |
| `GET /agent-runs`, `/agent-runs/{runId}`, `POST /agent-runs/{runId}/cancel`        | Runs, one run, stop                                    |

Below `/api/v1/organizations/{organizationId}`: `GET` and `POST /agents`, `GET`, `PATCH` and `DELETE /agents/{agentId}`, `GET /agents/schedule`, `/agent-models` and `/agent-runs`.
