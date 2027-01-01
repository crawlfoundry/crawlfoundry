# AI visibility through MCP and API

[Google questions in keyword research](keyword-discovery.md#find-questions) show searches on Google. AI searches are queries a model uses when answering.

A [connected program](mcp.md) reads how AI assistants talk about your brand, which pages they link to and where only competitors are named. It keeps questions, topics and brand names up to date. Reading and changing are free. It can also ask the assistants now, after a preview of the price.

Use `ai_checks_get` with `view: check` for a mentions check. In `mentions.gaps`, each value in `months` belongs to the entry at the same position in `monthKeys` (YYYY-MM). A null date is unknown. Missing months are gaps, not zeros. Earlier checks have no dates.

Use `ai_visibility_save` with `action=from_keywords` or `POST /api/v1/sites/{siteId}/ai/prompts/from-keywords` to watch 1 to 200 `keywordIds` from `keywords_list` with `filter.question=true`. Supply `brand` for new questions if no brand is known. `topic` is optional. Requires keywords `read` and AI visibility `write`. Active paid schedules also require `buy`.

No measurement starts. `done` and `same` identify newly watched and already watched questions. `refused` names each `keywordId` and `reason`. `watched`, `limit` and `schedules` show the count, limit and costs per run before and after the change. With both read rights, the `prompt` view of `ai_prompts_list` includes a matching `keyword` with `id` and `lists`.

## Ask like this

- "How visible are we in ChatGPT, Gemini and Perplexity compared with our competitors?"
- "Which questions leave us out, and which pages do the answers link to there?"
- "Ask ChatGPT and Gemini my ten most important questions."
- "Add ten questions about garden sheds under the topic Sheds."

## Tools

| Tool                       | What it does                                                                                                                                                                                                                                                                                      | Right   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `ai_visibility_get`        | `summary`, `share_of_voice` against competitors, `results` of every question and assistant, `changes`, `topics`, `brand`, `competitors`, `providers`, `brand_report`                                                                                                                              | `read`  |
| `ai_prompts_list`          | Questions with their newest result, one `prompt` with its course, `suggestions` for new ones                                                                                                                                                                                                      | `read`  |
| `ai_visibility_save`       | `prompt_add`, `prompt_change` and `prompt_bulk` for questions, `topic_rename` and `topic_mark` for topics, `answer_add` for an answer that somebody read in an assistant, `brand` for spellings of your brand, `competitor_adopt` to count confirmed competitors, `competitor_change` to name one | `write` |
| `ai_answers`               | Answers with an excerpt, one `answer` in full, earlier single questions as `explorations`. `cited_pages` and `cited_domains` that answers link to, `cited_questions` behind one of them                                                                                                           | `read`  |
| `ai_checks_get`            | Bought single checks of any domain, brand or question                                                                                                                                                                                                                                             | `read`  |
| `ai_preview`               | Quote saved questions (`questions`), a new check (`check`) or one question for your models (`exploration`). Buys nothing.                                                                                                                                                                         | `buy`   |
| `ai_exploration_reconcile` | Check a receipt by order ID without asking again.                                                                                                                                                                                                                                                 | `buy`   |

A running paid schedule asks whatever is watched. A program therefore needs `buy` to start or stop watching a question that such a schedule reads. The answer names the cost of the next run and the confirmed limit.

`topics` names for every topic how much it weighs and how often people search for it. `weightPercent` is its part of all counted answers. `searchesPerMonth` adds up the volumes of the stored keywords with the same topic. It is null while none is known and never changes the weight. `worthWorkFor` says why a topic with a weak share deserves work: many `answers`, many `searches` or both. `interval` adds the course.

`important` stands on topics that somebody marked as important. As a filter it makes `topics` show only those. `topic_mark` sets the mark or takes it off and names in `changed` where that changed something. Weight, share and `worthWorkFor` stay as they are.

A change of a topic returns `promptIds`, the questions it moved. `prompt_bulk` in `ai_visibility_save` gives them their former topic back.

In `results`, `state` chooses questions, and every assistant of such a question stays listed. With `not_mentioned` you find questions that at least one assistant answers without you, while another one may name you. Each assistant lists the competitors it names and the pages it links to.

For `answer_add` or `POST /ai/answers`, put the visible answer in `text`. If you get `visible_text_required`, copy the answer again.

`origin` says where an answer comes from. An answer over the interface of a model is not what people see in the app.

Check rates with `ai_visibility_get`, `view: check_terms` and `checkKind`. Only `ai_preview` gives a binding preview. For competitors and answers use `ai_visibility_site_delete` with `action: competitor_delete` or `answer_delete`. Use `ai_visibility_site_write` with `competitor_restore` or `answer_restore` and the same `competitorId` or `answerId` to restore them.

## Ask now

For a topic use `ai_preview` with `action=topic`, `topic` and `rows` (1 to 100), or `POST /ai/topics/preview` under the site. Optional `market` and `language` default to the website. Review the request fee and the price per answer before confirming. Find the check with `ai_checks_get` using `view=list` and `kind=mentions`. The list and `GET /ai-checks` include all checks visible to the selected client connection. Use `websiteId` to narrow the results to one website. Use `view=questions` with its `check` number or `GET /ai-checks/{check}/questions` under the organization. Pass `page.next` as `cursor` for more rows. Each item includes `question`, `platform`, monthly `volume`, `cited` and up to ten `sources`. Unknown volume and citation without sources are null.

For a single prompt, an assistant with `answered=false` has `cited=null`. With a checked domain, `cited=false` means the assistant answered without citing that domain.

### Ask your own models once

With `buy`, use `ai_preview` with `action=exploration` or `POST /ai/explorations/preview` under the site. Send `text`, `brand` and `providers`, for example `["openai","gemini"]`. Country and language default to the website. Use one payer per order. The preview and approval show the question, brand, country, language and models in price line order under `exploration`. Review the price and pass the stored `previewId` to `purchases_confirm` or `POST /purchases`. The order needs a covering budget or your approval. The question stays in the order history without adding a saved prompt or changing a schedule.

Use the first ID in `runs` as `explorationId`. With `read`, find earlier IDs and providers in `ai_answers` with `view=explorations` or `GET /ai/explorations`. While the models are answering, the list returns `running=true` and empty `results`.

Read one answer with `ai_answers`, `view=exploration`, `explorationId` and `provider`, or `GET /ai/explorations/{explorationId}/{provider}`. Pass `textNext` as `textFrom` and `linksNext` as `linksFrom` until each is null. The latter pages both citations and sources. A withheld answer returns `not_shared`.

For `unresolved`, use `ai_exploration_reconcile` with `explorationId` or `POST /ai/explorations/{explorationId}/reconcile` with an empty object. This requires `buy` and only checks the original order. It may settle the existing reservation once. If the provider cannot verify the receipt, the status stays open. Do not order again.

`ai_preview` names the price before anything is bought. `purchases_confirm` orders exactly that within [the budget](mcp.md#budget-and-purchases) or asks you.

- `questions` asks saved questions: named ones, a topic, all watched ones or what an earlier run left without an answer. `providers` chooses the assistants. `ai_visibility_get` with `view: providers` lists them with their price, currency and payer.
- The items show the usual price of an answer. `longer_answers` holds back what longer answers may cost on top. All items together are `maximumCents`, and `expectedCents` is the price without this reserve. What is not needed is released.
- `maxCents` is the most it may cost. The preview then shows how many of the questions fit.
- `check` asks one new question without saving it. The check belongs to this website, and its limits count.
- An answer to a saved question is reused for free for a day, a complete check for seven days. `project_context` with the view `purchases` names both and until when they are current. Asking again with `fresh` always needs the approval of a person.
- With your own account at a provider the prices are in US dollars, and the provider sends the invoice.

An assistant may not speak every language. The preview then refuses with `language_not_offered`. If no source is set up at all, the answer is [`not_configured`](errors.md#not_configured).

## Pages behind the answers

With `mentioned=false`, `ai_answers` with `view: cited_pages` shows only the pages behind answers that leave your brand out. Those pages could bring it in.

## Missing data

Answers come from four origins: the apps, search, the interfaces of the models and entries by hand without a known source. Only the `measurements` view combines them. Without `origin` you get the one with the most answers.

Answers bought from a data supplier, among them those of the apps and of Google, reach a program only where the agreement covers it. Otherwise `missing` says `not_shared` and names the assistants. After a change of spellings `waiting` counts the stored answers that still have to be counted again.

Use `ai_visibility_site_read` with `view: runs`, `run` or `export`. Use `ai_visibility_site_run` to cancel a run. To delete a prompt, use `ai_visibility_site_delete` with `action: prompt_delete`. To restore it, use `ai_visibility_site_write` with `action: prompt_restore`. The same pattern applies to `answer` and `competitor`. Use `ai_visibility_site_delete` with `action: topic_clear` to remove a topic from all prompts. The prompts and answers remain.

For a team check, use `ai_visibility_organization_run` to cancel it, `ai_visibility_organization_delete` to delete it or `ai_visibility_organization_write` to restore it.

## REST paths

The table uses `/api/v1/sites/{siteId}/ai` as its base. Use the full path shown for purchase confirmation.

| Path                                                                                                        | Content                                                                    |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `GET /summary`, `/share-of-voice`, `/results`, `/changes`, `/topics`, `/providers`                          | Figures and assistants                                                     |
| `GET` and `PATCH /brand`, `GET /brand-report`                                                               | Own brand, each model on one brand                                         |
| `GET` and `POST /competitors`, `PATCH` and `DELETE /competitors/{competitorId}` and `POST …/restore`        | Counted competitors                                                        |
| `GET` and `POST /prompts`, `GET`, `PATCH` and `DELETE /prompts/{promptId}` and `POST …/restore`             | Questions                                                                  |
| `GET /prompts/suggestions`, `POST /prompts/bulk`                                                            | Ideas, change many                                                         |
| `PATCH /topics/{from}`, `DELETE /topics/{topic}`, `PATCH /topics`                                           | Rename or remove a topic, mark as important                                |
| `GET` and `POST /answers`, `GET` and `DELETE /answers/{answerId}` and `POST …/restore`, `GET /explorations` | Answers                                                                    |
| `GET /explorations/{explorationId}/{provider}`                                                              | One answer with text and sources in pages                                  |
| `POST /explorations/preview`, `POST /explorations/{explorationId}/reconcile`                                | Price for your models or receipt lookup                                    |
| `GET /citations`, `/citations/domains`, `/citations/questions`                                              | Linked pages and domains                                                   |
| `GET /runs`, `/runs/{runId}`, `POST …/cancel`                                                               | Runs with progress and cost                                                |
| `POST /runs/preview`, `POST /checks/preview`                                                                | Price of asking now, then `POST /api/v1/sites/{siteId}/purchases` confirms |
| `GET /export`                                                                                               | A selection as a file                                                      |

Checks belong to the organization, so their paths start with `/api/v1/organizations/{organizationId}/ai-checks`. `GET` lists them, `GET /{check}` opens one by its number, `POST /{check}/cancel` stops it, `DELETE /{check}` and `POST /{check}/restore` lead to the trash and back, `GET /{check}/export` makes a file.

## Defaults and combined measurements

Read `defaults` and `measurements` with `ai_visibility_get`. For `measurements`, `days` sets the period and `rowLimit` limits each list to 1 through 100 rows. `total` gives the full count. The shares per assistant and brand belong to the current measurement, with `split=all` to every one. `current` names that measurement, `comparison` the single earlier one for all changes. `asked` and `answers` show gaps. Answers that have to stay in the app are listed in `missing`. Use `ai_visibility_save` with `action=defaults` and `providers` to save defaults. An empty list resets them. The API offers GET and PUT on `/ai/defaults` and GET on `/ai/measurements`.

Four more views read the same measurement:

| View                 | GET                          | Content                                                                                                                                                                                          |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `measured_questions` | `/ai/measurements/questions` | Every question at every assistant with state, newest answer, rank and comparison. `show` filters by `missing`, `won`, `lost` and `open`. `promptId` with `course=true` adds every earlier answer |
| `measured_topics`    | `/ai/measurements/topics`    | Share, change, leading brand and searches per topic. `topic` adds the course of every brand                                                                                                      |
| `measured_sources`   | `/ai/measurements/sources`   | Pages or, with `level=domains`, websites with share and change. Filter by `owner`, `kind`, `assistant`, `domain` and `search`                                                                    |
| `measured_source`    | `/ai/measurements/source`    | The questions and answers behind the page or website in `item`                                                                                                                                   |

To export the latest sources, use `ai_visibility_get` with `view: export_sources` or `POST /ai/measurements/sources/export` under the website. For pages over 30 days, send `{"selection":{"days":30,"view":"pages"}}`. Continue with `page.next` as `cursor`.

During a run `measured_questions` shows each answer as soon as it is there. `state` is `waiting`, `asking`, `counting`, `answered`, `failed` or `unresolved`, and `reason` says why an answer is missing, for example `balance` when the credit at the provider is used up. Do not ask again for that, read again later. `provisional` marks answers of a run that is not finished.

For new questions use `ai_preview` with `action=questions` or POST `/ai/runs/preview`. Pass `providers` and a list of `drafts` with `id` (new UUID), `text`, `brand`, `market`, `language`, `tracked` and optional `topic`. You need write and buy rights. Only an accepted purchase saves the questions. If a question exists already, `duplicate` names its `id` in `fields`. A running paid schedule also asks new watched questions from its next run on, up to its confirmed limit. Retry `purchases_confirm` with the same `previewId`. On a price increase, `preview_outdated` includes the new ceiling in `newMaximumCents`.

## Topic checks for research

Use `ai_preview` with `action=topic` or `POST /ai/topics/preview`. Add `research` with the number of a run on this website and optionally set `engine` to `google` or `chatgpt`. Omit `engine` for one request covering both. You need `buy` for `research` and `ai_visibility`. Country and language must match the run. These requests accept 1 to 250 rows and exclude `fresh=true`. If you omit both `research` and `engine`, the limit is 100 rows.

`emptyCents` is the price for zero matches. Confirm with `purchases_confirm` and the same `previewId`. The same request is free for 30 days. `volumeKind` distinguishes `google_searches` and `ai_estimate` on individual answers. Earlier topic checks carry either figure in `volume`.

For `state=check_unavailable`, there is no purchase to confirm. Check `existingCheck.reason`. For `running`, wait and preview again. For `not_shared`, ask the owner to check sharing. `existingCheck.number` identifies the check when you have read access. With read access, `running` lists the active order ID. If someone buys the same questions while approval is pending, `purchases_confirm` returns `already_bought` without buying again.

The questions view marks shortened answer text with `answerTruncated=true` and shortened source lists with `sourcesTruncated=true`. Older deliveries may lack both flags. The questions view reports unreadable and duplicate rows in `skipped`. A partly readable delivery is billed by rows delivered.

If the answer is shortened, use `ai_checks_get` with `view: page`, `check`, `module` and `page`. Start at page 1. For a single prompt, use `module: promptAnswers`. The [tools guide](tools.md) gives the REST path.

[Content comparisons through MCP and API](mcp-content.md)
