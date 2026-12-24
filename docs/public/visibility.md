# AI visibility

AI visibility shows whether AI models mention your brand and cite your website. You can record answers by hand, ask a model once or repeat questions on a schedule. Questions, recorded answers and reports work without a provider.

## Ask a question

1. Open **Prompt explorer** and enter question, brand, market and language. Choose the providers.
2. **Check price** shows estimate, maximum and exchange rate. The quote is valid for up to five minutes and only for this selection.
3. Confirm. The answers appear side by side, with the sources they cite.
4. **Save prompt to tracking** keeps question and answers without a second purchase.

**Ask the model** repeats a tracked question once. A website holds up to 200 tracked questions. Answers through the interface of a provider can differ from those in its app.

## Measure all questions on a schedule

One schedule per website covers all tracked questions and all chosen providers. Only people who manage the website can create, change, pause, run or delete it. Single requests also work with the right to edit.

1. Open **AI tracking** and the tab **Runs**, then **Set up schedule**.
2. Choose questions, providers and a daily, weekly or monthly date. The run starts within one hour after the chosen time.
3. Choose when the schedule ends. Twelve months are suggested.
4. Confirm the maximum per run, per month and in total until the end. That is the only approval. It never costs more, and only delivered answers are charged.

You can extend it at any time. You then see the new maximum and approve it again. Only a schedule whose answers are all free can run without an end.

New tracked questions join by themselves while they fit the confirmed maximum. The others wait until you adjust it. If the price list of the balance changes, no run starts until you confirm the schedule again.

Every run is one entry in the job list. It shows for each provider how many answers arrived and why others are missing. A question is asked again up to three times if the provider certainly did not charge it. After six hours the run ends with what it has. You can then ask for the missing answers again at a new price.

If answers from a provider are not on sale on a date, the run measures the others and reserves money only for them. If none are on sale, no run starts and nothing is charged. The schedule stays and measures everything again as soon as all answers are back on sale, without a new approval.

**Schedule requests** in the view of a question opens the same schedule. If there is none yet, this question is already chosen.

Schedules for single questions from before continue until you end them or approve the shared schedule. New ones can no longer be created.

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

If you want a model without web search, the operator [switches it off in the profile](providers.md#web-search-for-ai-answers). A model may also answer without searching although search is on.

The maximum can be far above the estimate, because it covers every search and every internal step of the model. Google AI costs money even if Google shows no AI answer. If you use OpenRouter, switch off provider keys of your own, mandatory plugins and paid presets there. The connection test cannot see them.

## If an answer is missing

A request that was never sent releases its amount. If it is unclear whether a request arrived, the maximum stays reserved for at most 24 hours after sending in a run and the same question is blocked for this provider, market and language. It is never sent twice. A late answer is still accepted. For Google AI, **Check receipt** looks for the original order.

Only amounts reported by the provider count as proven in the [invoice check](invoice-check.md). Amounts calculated from tokens remain estimates.

## API and local model

`POST /api/v1/workspaces/{workspace}/documents/visibility-runs` with `action` `quote` returns a price, `explorer-quote` one for the prompt explorer. Send the quote back unchanged to confirm it. After a broken connection, repeat the same confirmation.

Operators can use a model on the same machine free of charge. `CF_VISIBILITY_LOCAL` contains the following JSON, the server must accept `POST http://127.0.0.1:PORT/v1/chat/completions`.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```
