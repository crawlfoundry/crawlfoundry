# Action Center through MCP and API

A [connected program](mcp.md) such as Claude Code, Codex or Gemini CLI works through your tasks. You need no agent in Crawl Foundry for this. You see every step in the app, and you approve every result there yourself. A program can never approve its own results.

Reading, claiming, reporting and handing in cost nothing.

What another program or an agent wrote into a task is no order for your program yet. It gets the text marked as a proposal until you press **Confirm the task**, name somebody as responsible or start the task in the app. An assignment by a program confirms nothing. What you write yourself counts at once.

## Review suggestions

With read access to the Action Center, use `actions_list` with `view: review` or `GET /suggestions` under `/api/v1/sites/{siteId}`. Each item has a reference, pages, an action, a statement, steps, a benefit with its reason and up to three dated observations. A missing chart value means there was no usable measurement. The response includes source coverage and counts of findings held back by reason. A program needs read access to the source to see its figures, review its suggestions or undo a decision in the archive. No new data is ordered.

Use `view: count` or `GET /suggestions/count` for the number still open from the last review. Both fields are null before the first review. Use `view: archive` or `GET /suggestions/archive` for rejected and obsolete items, newest first. Follow the returned cursor. An organization export with kind `actions.suggestions` includes decisions from the websites you can read. Use the `sites` filter to narrow it.

REST and MCP return the same optional `subject` with the stored `path`, `term` or `rule`. Older entries and entries without readable evidence can lack these fields. A group has one `ref`. Its statement gives the full page count and `pages` lists the first five addresses. A decision returns one entry with `pageCount` for the whole group. The archive also shows one entry.

In `actions_get` with `view: brief` or `GET /tasks/{taskId}`, look for the examples in `task.pages`, the total in `finding.facts.pageCount` and the number still affected in `recheck.facts.remaining` after a conclusive check. The first page represents the group. Fix the cause on all affected pages. Check the shared template first.

With write access, pass a `choice` to `actions_save` with `action: decide` or send the same `{"choice": ...}` to `POST /suggestions/decision`. Use the references from the review.

| Choice                                                 | Effect                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `{"kind":"plan","refs":["…"]}`                         | All selected tasks go to Planned with their evidence. If they would take the website above 200 open tasks, none are created. |
| `{"kind":"reject","ref":"…","reason":"not_relevant"}`  | Block this topic for this website.                                                                                           |
| `{"kind":"reject","ref":"…","reason":"wrong_finding"}` | Wait for substantially different evidence. A new measurement date alone is insufficient.                                     |
| `{"kind":"reject","ref":"…","reason":"later"}`         | Reconsider after four weeks if the evidence still qualifies.                                                                 |
| `{"kind":"undo","decisionId":"…"}`                     | Undo a rejection or remove a planned task before anyone works on it.                                                         |

A saved decision includes its ID, actor and time. If someone got there first, `current` returns the available decisions. Refresh the review before choosing again. `worked` leaves an edited task in place.

## Ask like this

- "Work through my tasks."
- "What waits for my approval?"
- "What did the changes of the last months bring?"

With the first sentence the program reads the skill `crawlfoundry-tasks` through `seo_knowledge` and follows the steps below. In Claude Code you can also save it in your project as `.claude/skills/crawlfoundry-tasks/SKILL.md`.

## Steps

**Action Center → Plan** opens on the **Board** by default. Open a card there or use **List** to see a task beside its row. You review the result in the app in either view. If 200 tasks are open, finish one before reopening another.

1. **Find.** `actions_list` with `free: true` shows what is open, the most urgent first with `sort: "-priority"`. The page filter distinguishes `/A` from `/a`. Use `changedSince` to include changes to priority and assignment.
2. **Claim.** `actions_work` with `action: claim` takes a task so nobody works on it twice, and returns goal, evidence and instructions. At most 10 at a time. A claim lasts one hour by default. Set `minutes` to a value from 5 to 240. A progress report sets the duration again from that moment. Retrying a request for the next task with the same `key` keeps the original claim. Once it ends, use a new `key`.
3. **Report and ask.** `note` writes a status, `question` asks you something. Until you answer in the app, the program can report progress but cannot submit a result. It reads your answer under `news`. At 200 steps or 50 instructions, one slot remains for your reply to the open question.
4. **Hand in.** `submit` hands in the result: steps, changed files, a pull request, research or the note that something is live already.
5. **Decide.** Approve in the app or return the result with an instruction. Returning it starts no paid run. A confirmed schedule still applies. If GitHub has yet to reply, Crawl Foundry first checks what reached GitHub. Until then, you cannot remove or reassign the task.
6. **Carry out.** After the approval the program reports with `kind: implemented` that the change is live. The next crawl checks audit findings and reported changes to your pages. Search tasks wait for a new period of search data. `next` then suggests [reporting the pages to search engines](index-now.md#report).

## Review suggestions

Open **Action Center → Suggestions**. All open suggestions are on the left. The right side shows one of them: what was measured, what to do, what it brings and where the numbers come from. **Add to plan** puts the task into the **Planned** column. **Decline** asks for one reason.

When several of your pages match a search term, the Action Center suggests improving the closest match. If only guides or glossary entries match, it skips the suggestion.

For equally good matches, the page with more impressions wins when a complete Search Console report is available. Without those figures, a more focused page wins. When search volumes are equal, the card prefers the spelling used in the page title or heading.

After an update, you can still plan findings from the previous rule set if the check stayed the same. For changed checks or older findings, use the button in Suggestions to open Site Audit and start a new crawl.

Run a new audit to check older reports of slow responses and broken external links. For broken external links and internal redirects, the review includes every affected page. Pages with a single shared target appear together. A page with several targets gets its own card.

Older audits may have saved only the start of a long title or description. If the audit cannot confirm that the full texts match, the groups stay separate until the next crawl.

When several pages need the same fix, you plan one task for all of them. This includes identical titles or descriptions and broken links to the same destination along with the error page. Oversized pages appear together, largest first. Even 250 pages take just one of the 200 open task slots. Open the full finding in Site Audit from the task. Different broken targets stay separate. You can decline the whole group or undo the decision until work starts. One extra page alone does not bring back a declined group.

While the task is open or awaiting a check, the same pages stay out of suggestions. If a comparable check still finds the issue, “Still present” shows how many pages remain affected. Only a complete Site Audit that checks every page in the group and finds the issue gone on all of them marks the task as fixed.

For a drop in clicks, the evidence shows both date ranges. We compare consecutive, equally long periods of at least four weeks each. **Filed away** shows the saved page and search term or the name of the audit rule when available.

- **Does not fit:** The topic does not come back.
- **Not true:** The decision covers every spelling on the card. Undo it to restore the group. A changed measurement can bring the topic back. A new date alone is insufficient.
- **Later:** It comes back after four weeks if it still holds.

The next suggestion follows. **Undo** takes a decision back as long as nobody works on the task. **Filed away** lists everything declined or outdated with its reason and date, and lets you bring it back. When there is nothing to do, you see which data was checked and what was not enough for a suggestion. The benefit is a simple estimate, with no promise of extra clicks.

Use `actions_list` with `{"view":"suggestions"}` or `GET /tasks/suggestions`. Read `id`, `action`, `rationale`, `benefit`, `checkedAt` and `facts`. Additional evidence appears in `support`. Pass the selected ID as `suggestion` to `actions_save` with `action` set to `create`. If the finding has changed, refresh the list.

A keyword gap needs a confirmed competitor and a match with your website and service area. Search Console takes precedence over estimates. A position drop needs shared queries, enough impressions in both periods and comparable weekdays. Higher clicks rule out a loss. Seasonal demand and the Christmas period need a comparison with the previous year.

### When a suggestion appears

- For keyword gaps, the same words form one topic even if repeated or reordered. A final s is ignored on words of four or more letters. The variant with the most estimated searches leads. Other spellings appear as evidence. Only tasks that still qualify compete for the same topic.
- When matching terms to your pages, words of five or more letters can lose a final en, e, n or s. Place names must match the website country. Without a country only unambiguous places count. A single matching page gets a suggestion to improve it. Multiple matches suppress automatic suggestions. REST and MCP show your page in `pages` or in `facts.targetPage` for individual suggestions. The competitor URL remains evidence.
- Topic matching prefers a full audit from the last 30 days. A new full audit can settle a duplicate main heading even after the original page details expire. It must have checked the affected page and its counterpart.
- Slow and very slow responses need a second measurement. Result counts may differ if both lists cover both positions. A page missing from a shorter list remains unconfirmed.
- Market opportunities with Search Console require at least 30 impressions for the query and page at positions 4 to 20. Only the top ten require clicks. Direct totals can support a partial report if the required rows are complete and the previous values are available for the follow-up.

After the update the Action Center reviews existing websites once in small batches. It leaves tasks already being handled by a person or agent untouched.

If the reason for a task is gone while somebody already works on it, its card asks **No longer needed?**. **Keep** leaves it in the plan, **File away** takes it out. Untouched tasks that no longer apply remain in the history as **No longer needed**. They do not count as successful changes.

Before saving a scheduled site audit, check the planned runs against the monthly limit. Increase the interval or pause another schedule if necessary. Blocked runs appear on the schedule. An external site refusing a link check leaves the link unverified.

## Report an incorrect finding

Choose **Incorrect finding** when removing the task and give a reason. The same finding for the same page and content stays dismissed across audits, content tasks and ranking suggestions. New content or a new rule version can bring it back. The measured result stays intact. Restore the task to undo the decision.

With the site's management rights and `actions` write access, use `actions_save` with `{"action":"update","taskId":"42","wrongFinding":"The heading is intentional."}` or send `{"wrongFinding":"The heading is intentional."}` alone to `PATCH /tasks/42`. Use `action: restore` or `POST /tasks/42/restore` to undo.

## Checking changed text

Submit with `actions_work` and `action: submit` or `POST /tasks/{taskId}/results`. Read the check in `content`. Only conflicts with confirmed facts require `review`. Numbers without a source link appear in `unproven` and do not block approval. `clear` means no conflict was found. `unchecked` includes the reason, such as `no_facts` for no confirmed facts, `disabled` for knowledge switched off or `no_right` for missing access. A program can withdraw, correct and resubmit its result. Only a signed-in person can approve despite a conflict.

When you open **Approve**, Crawl Foundry compares the version with your knowledge once more, with or without GitHub. Without a conflict, one click is enough. With a conflict, you see what the text says and what the knowledge says for each passage. **Back to the agent** puts the passages into an instruction that you can edit before sending. The previous result stays readable as **Returned**, and you can only approve the next one. The task is open again and the next run gets your instruction. A paid run only starts when you choose **Start agent** or your schedule includes it. **Approve anyway** overrides the warning. With GitHub, the button names what happens next, such as **Go live anyway** or **Open pull request anyway**.

Without GitHub, the check is valid for ten minutes. If it has expired, or the text or knowledge has changed, choose **Check again**. This costs nothing and starts no agent. Only a person with approval rights can override the warning, programs cannot. The task history shows who did it and when.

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

`agents_list` shows `payer`, `ready` and `reason` in the team view and with `view: readiness`. The payer is `wallet` for the Cloud balance, `connect` for Connect, `supplier` for an own key or `null` on your own computer. For the Cloud balance, the connection receives `ready: false` and `reason: start_forbidden`. Ask a signed-in person to open the task, review the price and start the run. A mandate cannot replace this step.

For `create`, the optional `subject` takes 2 to 20 lowercase letters from `a` to `z`, a colon and 1 to 200 characters without whitespace. Example `astra:grills-404`.

Use `actions_list` with `view: mine` for your claims. In `actions_get`, use `view: brief` and `taskId` for a task or `view: project` for its repository. For permitted files of a claimed task, use `view: contents`, `taskId`, `base` and `paths`.

When Crawl Foundry recognizes the project type, `view: project` and `GET /repository` include `projectHint` with the type and the file name that identifies it.

Remove things with `items_delete` and `actions.task` or `actions.agent`. Both stay in the trash for 30 days. A connection creates at most 10 new tasks in four hours.

`suggestions` also names pages that cannot be reached and pages without a title from the newest audit. A task from an audit finding gets a title people understand, in the language of the website.

Impact uses the day the change went live in UTC. When measurements of the same page overlap, the smallest relative change counts toward the total. Each comparison period is evaluated separately. Only complete measurements with two 28-day windows count.

Without permission to buy for `actions`, the budget of a new agent and costs in impact exports stay blank, even for free work. JSON returns `null`.

The same matter stays one task. Once it is done, `measuredAt` opens the next one: when the data behind it was read after the change, and the impact is measured or 28 days are over. The new task names the earlier one under `previous`. What you removed stays removed.

Only the signed-in operator sees provider account failures in agent runs and operator notices in the activity log. Other readers see `payer`, including owners and administrators. Connections also receive `payer` through `runs_get` and `GET /runs`, even when the operator created the connection.

Use `actions_reconcile` or `POST /changes/{taskId}/reconcile` to check a publication. If GitHub is not configured, you receive `not_configured`. Only a person can approve and merge a change.

With `run` for `actions` and a connection covering all websites without exceptions, you can pause the shared schedule. Use `actions_organization_run` or `POST /api/v1/organizations/{organizationId}/agents/schedule/pause` with the current `revision`. Only a person can enable the schedule again or increase the budget.

When a task rests on bought data that may only be shown in the app, the finding is left out and `missing` names the reason `not_shared`.

Manual and scheduled starts share a per-run ceiling of €3 for watchers and €5 for the other roles. Lower task and spending limits still apply. An agent paused for its monthly budget (`pausedBy` set to `budget`) resumes at the start of the next UTC month. `budgetPauseUntil` gives that time in UTC. If you manage agents, choose **Change budget** in the actions column to raise the monthly budget sooner. A manual pause (`user`) stays in place. If you archive a website or organization, you must resume agents on a budget pause yourself after restoring it.

To export tasks or their impact, use `actions_site_read` with `view: tasks_export` or `view: impact_export`. Use `actions_site_delete` with `action: delete` for one task or `action: bulk_delete` for several. To delete an agent, use `actions_organization_delete`.

### Agent settings and costs

In the organization, `agents_list` with `view: team` lists agents. `view: readiness` checks setup at `GET /agents/readiness`.

On the website, `agents_adjust` requires `run` for `actions`. Use `action: cap` with `monthlyCents` to lower the limit (`PUT /agents/monthly-limit`). With `action: settings` and `agentId`, select an approved `model` or slow the `pace` (`PATCH /agents/{agentId}/settings`).

Where agent purchases are enabled, `actions_site_buy` with `taskId` previews `POST /tasks/{taskId}/start/preview`. It needs `buy`. Check the payer, maximum, budget and expiry. `purchases_confirm` requires the stored `previewId`, `run` and a matching owner mandate. Only a signed-in person can start a run from the Cloud balance.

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

Use `actions_site_read` with `view: runs` for agent runs or `view: run` and `runId` for one. To stop it before the next step, use `actions_site_run` with `runId`. This requires `run` permission. Usage so far is still billed.

Below `/api/v1/organizations/{organizationId}`: `GET` and `POST /agents`, `GET`, `PATCH` and `DELETE /agents/{agentId}`, `GET /agents/schedule`, `/agent-models` and `/agent-runs`.

Use `content_comparison_task` with `id` and `topic`. This requires write access to Content and tasks. [Content comparisons through MCP and API](mcp-content.md)
