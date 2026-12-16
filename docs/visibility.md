# AI visibility measurements and Prompt Explorer

[Deutsch](de/ki-sichtbarkeit.md) · [Local development](../README.md)

Existing prompts, manually recorded answers and the visibility report work without configured providers. External model queries are disabled until the operator enables provider credentials or configures a free local model.

## Configured providers and consumer default models

Each provider runs behind a dedicated adapter with web search/grounding enabled by default so results match what regular consumer users see. Model identifiers live in one central configuration map (`packages/core/src/providers/visibility-models.ts`) with optional per-provider overrides.

| Provider            | Consumer default API ID                                                         | Web search / grounding                                             | Price basis (USD)                                                                    |
| ------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| OpenAI (ChatGPT)    | `gpt-6-luna` (`gpt-6.2-sol` optional)                                           | Responses API `web_search` tool + `web_search_call.action.sources` | $0.01 / search + tokens ($0.10 / $0.50 per 1M)                                       |
| Google Gemini       | `gemini-3.8-flash`                                                              | `google_search` grounding + `groundingMetadata`                    | $0.014 / search query + tokens ($0.75 / $3.75 per 1M promo; $1.50 / $7.50 from 2027) |
| Perplexity          | `perplexity/sonar` (Agent API `/v1/agent`)                                      | Native `web_search` tool + `search_results`                        | $0.001–$0.0025 / search + tokens ($0.25 / $2.50 per 1M)                              |
| Anthropic (Claude)  | `claude-sonnet-5-5`                                                             | Messages API `web_search_20250305` + `citations`                   | $0.01 / search + tokens ($2.00 / $10.00 per 1M)                                      |
| Google AI Overviews | DataForSEO `serp/google/organic/live/advanced` (`load_async_ai_overview: true`) | Google Search live SERP references                                 | $0.004 live ($0.0012 standard queue)                                                 |
| Google AI Mode      | DataForSEO `serp/google/ai_mode/live/advanced`                                  | Google Search AI Mode references                                   | $0.004 live ($0.0012 standard queue)                                                 |
| Local (self-hosted) | Operator-configured (`local-qa:1` etc.)                                         | Off unless returned by loopback service                            | €0.00 (free self-hosted option)                                                      |

For persistent local development with a free loopback model, place `visibility.json` beside `postgres` (or set `CF_VISIBILITY_LOCAL` in production):

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```

## Prompt Explorer, consent and billing

1. In **AI visibility → Prompt Explorer**, enter a question, target brand, market, language and choose one or more configured providers.
2. Click **Check price** to preview the itemized USD estimate, EUR conversion rate, binding EUR maximum, available balance and remaining daily limit before any booking occurs.
3. Confirming runs all selected providers and reserves up to the binding EUR maximum in the wallet ledger and applicable budget counters before outbound dispatch. Actual measured usage settles on completion and returns any unused reserve. Ambiguous post-send timeouts mark runs `unresolved` without automatic duplicate purchases; DataForSEO requests can be reconciled via read-only receipt lookup (`Check receipt`).
4. Click **Save prompt to tracking** to persist the question and collected answers without repeating provider calls.
5. On individual prompts, **Ask the model** and **Schedule requests** support single-run and recurring daily/weekly checks (`1–30` runs) per provider.

## Limits and endpoints

- Up to **200 tracked prompts** per site and **3,000 answers per run** (matching the legacy tracker contract), with spending controlled via per-run binding maximums, wallet balance and daily/monthly organization budgets.
- Citations are stored as normalized public URLs without query parameters or fragments; additional retrieved URLs remain separate under sources, and detected brand names are stored alongside each exploration result.
- The optional loopback endpoint remains `POST http://127.0.0.1:<port>/v1/chat/completions` (`max_tokens: 512`, `finish_reason: "stop"`, up to 50 citations and 50 sources).
