# AI visibility through MCP and API

A [connected program](mcp.md) reads how AI assistants talk about your brand, which pages they link to and where only competitors are named. It keeps questions, topics and brand names up to date. Reading and changing are free. It can also ask the assistants now, after a preview of the price.

## Ask like this

- "How visible are we in ChatGPT, Gemini and Perplexity compared with our competitors?"
- "Which questions leave us out, and which pages do the answers link to there?"
- "Ask ChatGPT and Gemini my ten most important questions."
- "Add ten questions about garden sheds under the topic Sheds."

## Tools

| Tool                 | What it does                                                                                                                                                                                                                                                                                      | Right   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `ai_visibility_get`  | `summary`, `share_of_voice` against competitors, `results` of every question and assistant, `changes`, `topics`, `brand`, `competitors`, `providers`, `brand_report`                                                                                                                              | `read`  |
| `ai_prompts_list`    | Questions with their newest result, one `prompt` with its course, `suggestions` for new ones                                                                                                                                                                                                      | `read`  |
| `ai_visibility_save` | `prompt_add`, `prompt_change` and `prompt_bulk` for questions, `topic_rename` and `topic_mark` for topics, `answer_add` for an answer that somebody read in an assistant, `brand` for spellings of your brand, `competitor_adopt` to count confirmed competitors, `competitor_change` to name one | `write` |
| `ai_answers`         | Answers with an excerpt, one `answer` in full, earlier single questions as `explorations`. `cited_pages` and `cited_domains` that answers link to, `cited_questions` behind one of them                                                                                                           | `read`  |
| `ai_checks_get`      | Bought single checks of any domain, brand or question                                                                                                                                                                                                                                             | `read`  |
| `ai_preview`         | Shows what asking saved `questions` now or one new `check` costs. Buys nothing                                                                                                                                                                                                                    | `buy`   |

A running paid schedule asks whatever is watched. A program therefore needs `buy` to start or stop watching a question that such a schedule reads. The answer names the cost of the next run and the confirmed limit.

`topics` names for every topic how much it weighs and how often people search for it. `weightPercent` is its part of all counted answers. `searchesPerMonth` adds up the volumes of the stored keywords with the same topic. It is null while none is known and never changes the weight. `worthWorkFor` says why a topic with a weak share deserves work: many `answers`, many `searches` or both. `interval` adds the course.

`important` stands on topics that somebody marked as important. As a filter it makes `topics` show only those. `topic_mark` sets the mark or takes it off and names in `changed` where that changed something. Weight, share and `worthWorkFor` stay as they are.

A change of a topic returns `promptIds`, the questions it moved. `prompt_bulk` in `ai_visibility_save` gives them their former topic back.

In `results`, `state` chooses questions, and every assistant of such a question stays listed. With `not_mentioned` you find questions that at least one assistant answers without you, while another one may name you. Each assistant lists the competitors it names and the pages it links to.

`origin` says where an answer comes from. An answer over the interface of a model is not what people see in the app.

## Ask now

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

Answers come from four origins: the apps, search, the interfaces of the models and entries by hand without a known source. They are never added up. Without `origin` you get the one with the most answers.

Answers bought from a data supplier, among them those of the apps and of Google, reach a program only where the agreement covers it. Otherwise `missing` says `not_shared` and names the assistants. After a change of spellings `waiting` counts the stored answers that still have to be counted again.

## REST paths

All paths are below `/api/v1/sites/{siteId}/ai`, except for the checks.

| Path                                                                                                        | Content                                              |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `GET /summary`, `/share-of-voice`, `/results`, `/changes`, `/topics`, `/providers`                          | Figures and assistants                               |
| `GET` and `PATCH /brand`, `GET /brand-report`                                                               | Own brand, each model on one brand                   |
| `GET` and `POST /competitors`, `PATCH` and `DELETE /competitors/{competitorId}` and `POST …/restore`        | Counted competitors                                  |
| `GET` and `POST /prompts`, `GET`, `PATCH` and `DELETE /prompts/{promptId}` and `POST …/restore`             | Questions                                            |
| `GET /prompts/suggestions`, `POST /prompts/bulk`                                                            | Ideas, change many                                   |
| `PATCH` and `DELETE /topics/{topic}`, `PATCH /topics`                                                       | Rename or remove a topic, mark as important          |
| `GET` and `POST /answers`, `GET` and `DELETE /answers/{answerId}` and `POST …/restore`, `GET /explorations` | Answers                                              |
| `GET /citations`, `/citations/domains`, `/citations/questions`                                              | Linked pages and domains                             |
| `GET /runs`, `/runs/{runId}`, `POST …/cancel`                                                               | Runs with progress and cost                          |
| `POST /runs/preview`, `POST /checks/preview`                                                                | Price of asking now, then `POST /purchases` confirms |
| `GET /export`                                                                                               | A selection as a file                                |

Checks belong to the organization, so their paths start with `/api/v1/organizations/{organizationId}/ai-checks`. `GET` lists them, `GET /{check}` opens one by its number, `POST /{check}/cancel` stops it, `DELETE /{check}` and `POST /{check}/restore` lead to the trash and back, `GET /{check}/export` makes a file.
