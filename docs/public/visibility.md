# AI visibility

AI visibility shows whether AI models mention your brand and cite your website. You can record answers by hand, ask a model once or repeat questions on a schedule. Questions, recorded answers and reports work without a provider.

## Ask a question

1. Open **Prompt explorer** and enter your question. Website, brand, market and language are filled in and can be changed.
2. Choose the AI systems. Claude costs the most and is not chosen in advance.
3. **Ask** shows every part with its maximum price and who pays. Nothing is bought before you confirm. The same question opens for free for 7 days.
4. The result shows who is named, in which order and which websites the answers rely on.
5. **Add to AI tracking** takes over the question with brand, market and language, so you can measure it again.

The prompt explorer uses the same [checks](tools.md) as **Tools** and needs the access to SEO data. It does not ask models you connected yourself, a local model or data bought through Crawl Foundry with your own installation. For those, add the question under **AI tracking** and choose **Ask the model**. Questions from the previous explorer stay readable below the form.

**Ask the model** repeats a tracked question once. A website holds up to 200 tracked questions. Answers through the interface of a provider can differ from those in its app.

## Measure all questions on a schedule

One schedule per website covers all tracked questions and all chosen providers. Only people who manage the website can create, change, pause, run or delete it. Single requests also work with the right to edit.

1. Open **AI tracking** and the tab **Runs**, then **Set up schedule**.
2. Choose questions, providers and a daily, weekly or monthly date. The run starts within one hour after the chosen time.
3. Choose when the schedule ends. Twelve months are suggested.
4. Confirm the maximum per run, per month and in total until the end. That is the only approval. It never costs more. Delivered answers are charged, and with the apps also an ordered answer without a text.

You can extend it at any time. You then see the new maximum and approve it again. Only a schedule whose answers are all free can run without an end.

New tracked questions join by themselves while they fit the confirmed maximum. The others wait until you adjust it. If the price list of the balance changes, no run starts until you confirm the schedule again.

Every run is one entry in the job list. It shows for each provider how many answers arrived and why others are missing. A question is asked again up to three times if the provider certainly did not charge it. After six hours the run ends with what it has. You can then ask for the missing answers again at a new price.

If answers from a provider are not on sale on a date, the run measures the others and reserves money only for them. If none are on sale, no run starts and nothing is charged. The schedule stays and measures everything again as soon as all answers are back on sale, without a new approval.

**Schedule requests** in the view of a question opens the same schedule. If there is none yet, this question is already chosen.

Schedules for single questions from before continue until you end them or approve the shared schedule. New ones can no longer be created.

## Answers from the apps

A schedule can also ask the apps of ChatGPT and Gemini. You then see what people read there, not what a model says through its interface. Choose them in the schedule under **Answers from the apps**. They are never chosen in advance, and an existing schedule does not get them by itself.

- The questions are ordered together and the answers arrive later, usually within one hour. Answers you ask for again are ordered right away and therefore cost twice as much as in the schedule.
- **Ordered** in a run means that a question is on its way. **Waiting** means that it was not sent yet and costs nothing so far. Waiting questions end after six hours.
- After twelve hours an ordered question counts as **Unresolved**. It is never ordered twice. The maximum stays reserved for at most 24 hours after sending. A late answer is still accepted, for up to 30 days.
- An ordered answer is charged even if the app returns no text. The run then says so, and asking again is charged anew.
- The Gemini app is not confirmed for German yet and cannot be chosen while a tracked question is in German.
- If another account would order the answers, they rest until you confirm the schedule again. The other providers go on.

The apps are not available in the prompt explorer, for single questions and for data bought through Crawl Foundry with your own installation.

## Pages AI cites

**AI visibility → AI citations** lists the pages and domains that answers to your tracked questions link to. You see how many answers link to you, to your competitors and to others.

- One answer counts once for each address, however many links it holds. **Only read** shows sources an assistant opened but did not link in the answer.
- Click an address to see the questions behind it.
- Answers from the apps, from Google Search and from the interfaces of the models are never added up. Choose the origin at the top. Without a choice you see the one with the most answers.
- The change against the period before appears when at least 90 percent of the questions were measured with the same assistants in both periods. It is given in percentage points.
- Competitors are shown separately once you have entered them. You can take over confirmed domains from the competitor analysis.

## Compare topics

**AI visibility → Topics** groups questions about the same subject. At the top you see your share of all mentions against your competitors, over time and now. A click on a topic in the table shows both for this topic only.

Two figures say how important a topic is. They are never mixed:

- **Weight** is the part of all counted answers that belongs to the topic. It counts exactly this much in "Brand mentioned" of the overview. More questions or more assistants for a topic raise its weight.
- **Monthly searches** adds up the search volumes of the keywords in your keyword database that carry the same topic or read exactly like a question. Without such a keyword it says "not known". This view buys nothing.

A target marks where work pays off: your share is at least a fifth below your average, and the topic has at least as many answers or searches as an average topic.

The star marks topics that matter to you, for example a small topic with a lot of revenue. You can sort by it and filter with **Only important**. Weight, share and target do not change with it. Renaming keeps the star. If you merge topics and one of them is important, so is the merged one.

Rename a topic right in the table. Select several to merge them or to remove the topic. Questions and answers stay, and you can undo the change right afterwards. **Brand** holds how answers write your name and those of your competitors. Counting again is free.

## Export

**Export** saves citations and answers as CSV, answers also as JSON. A request without an answer stands there with its reason and never counts as "not mentioned". Some providers do not allow their answers to be passed on, for example Google and the apps. If the selection contains one, no file is created. Choose another origin or provider then.

## In the overview

**Overview → AI visibility** answers two questions for the chosen period.

- **Do AI assistants mention you?** A sample from your tracked questions. You see how many answers mention or link to you, how large your share of all mentions of your brand and your competitors is, and which websites they cite. Questions that name your brand do not count towards the share. A competitor needs a brand name, because its domain rarely appears in a sentence.
- **Do visitors come from AI?** Visits for which your visitor source reports an AI service as the origin. The number is a lower bound, because many apps send no origin. Clicks from Google AI Overviews count as normal Google searches. The daily fetch of the visitor source also stores the last 30 days. Other periods load when someone who may manage the website opens them.

The trend has one point for each measurement. A measurement is a run of the schedule, or a run by hand over all of its questions and assistants. Repeated and single answers complete the last measurement before them if the question and the assistant belonged to it. Otherwise they only count in the figures of the period. Before the first measurement, one point stands for one day.

## Supported models

The first permitted model of a provider answers. Claude and Perplexity answer through OpenRouter, because their own interfaces give no reliable maximum for an answer with web search. If no maximum can be calculated for a model, it is not offered. Crawl Foundry never switches to another one by itself.

| Provider      | Models                                                                           | Web search                         |
| ------------- | -------------------------------------------------------------------------------- | ---------------------------------- |
| OpenAI        | `gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`                                     | One search per answer              |
| Google Gemini | `gemini-2.5-flash-lite`                                                          | Yes                                |
| Google Gemini | `gemini-3.8-flash`                                                               | No                                 |
| Anthropic     | `claude-sonnet-5-5`, `claude-opus-5-5`                                           | Up to three searches               |
| Perplexity    | `perplexity/hydra-1-flash`                                                       | No                                 |
| OpenRouter    | `openai/gpt-6-luna`, `openai/gpt-5.2`, `openai/gpt-5-mini`, `openai/gpt-4o-mini` | One search with up to five results |
| OpenRouter    | `anthropic/claude-haiku-5.5`, shown as Claude                                    | One search with up to five results |
| OpenRouter    | `perplexity/sonar`, shown as Perplexity                                          | One search per answer              |
| Google Search | AI Overview and AI Mode                                                          | Part of the result                 |
| Apps          | ChatGPT and Gemini as people use them, only in runs                              | The app decides                    |

If you want a model without web search, the operator [switches it off in the profile](providers.md#web-search-for-ai-answers). A model may also answer without searching although search is on.

The maximum can be far above the estimate, because it covers every search and every internal step of the model. Google AI costs money even if Google shows no AI answer. If you use OpenRouter, switch off provider keys of your own, mandatory plugins and paid presets there. The connection test cannot see them.

## If an answer is missing

A request that was never sent releases its amount. If it is unclear whether a request arrived, the maximum stays reserved for at most 24 hours after sending in a run and the same question is blocked for this provider, market and language. It is never sent twice. A late answer is still accepted. For Google AI, **Check receipt** looks for the original order.

Only amounts reported by the provider count as proven in the [invoice check](invoice-check.md). Amounts calculated from tokens remain estimates.

## API and local model

`POST /api/v1/workspaces/{workspace}/documents/visibility-runs` with `action` `quote` returns a price, `explorer-quote` one for a single question to several connected models. Send the quote back unchanged to confirm it. After a broken connection, repeat the same confirmation.

Operators can use a model on the same machine free of charge. `CF_VISIBILITY_LOCAL` contains the following JSON, the server must accept `POST http://127.0.0.1:PORT/v1/chat/completions`.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```
