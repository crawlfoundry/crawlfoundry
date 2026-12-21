# Keyword discovery

[Deutsch](de/keyword-recherche.md) · [Providers](providers.md) · [Web suggestions](autocomplete.md) · [Purchases](adr/0005-seo-purchases.md)

Keyword discovery turns 1 to 20 seed terms into a list of candidates for one market and language (German, English, French or Spanish). Each research run is stored in the workspace with a number, can be reopened and extended with further seeds. Every candidate keeps where it came from: the source, the seed, the expansion group, the AI prompt and model or the competitor domain.

## Free sources

Starting a run collects at once, without cost:

- **Saved keywords** of the workspace in the same market that contain the seed. Their fresh metrics (30 days) are reused.
- **Search Console** queries that match a seed: every seed word occurs by stem or as a word start of at least five letters, or the seed written as one word ("autofotografie" for "Auto Fotograf"). They come from the stored query rows or, without those, from the report the Search Console page shows. Each candidate keeps clicks, impressions, average position and its best page in its provenance. Without data the source reports `not_stored`.
- **Site audit** page titles of the latest audit. A title is no keyword: only parts that read like a search remain (split at every separator, two to four words, no calls to action such as "buchen" or "Kontakt", no brand repeated across the site), and they must match a seed.
- **Autocomplete** in groups: base, question words for the language, prepositions, modifiers and optionally the alphabet. The worker asks the configured source at most four times per second for the whole installation, shared with live suggestions, and stores each answer for 7 days in an installation-wide cache. The cache key is a hash of the source, the folded phrase, market and language. It holds no workspace or person. Failed lookups mark the source as partial and the rest of the run continues.
- **People also ask and related searches** of the newest stored result page of each saved keyword that matches a seed. Result pages store both since 2026-12. Without such a page the source reports `not_stored`, and the next ranking check fills it.

Autocomplete keeps only suggestions that relate to their seed: every seed word occurs, or most of the seed written without spaces ("auto fotografie kurs", "autofotograf hamburg"). Google falls back to shorter prefixes for long words, so "autofotografie b" can return "autofoto booth london". Those fallbacks are dropped.

Starting a run sends the seed expansions to the configured autocomplete source. Live suggestions while typing use a separate endpoint with the base lookup only, from three characters, the same cache and at most 30 uncached lookups per person and minute. The browser waits for a pause in typing and asks the server, never Google. See [Web suggestions](autocomplete.md).

`GET /search-console` offers free starting points without a seed: the 25 queries with the most clicks and the 25 with the most impressions on positions 8 to 20. `GET /competitors` lists known competitors of the website for free: named in the Brain, fixed for rankings, found in the newest stored result lists (top 20, last 60 days) or analyzed in a domain analysis, each with its origins, the saved keywords it appears for and how many of them the own website ranks for too. Platforms such as social networks, video and image sites stay out.

Before anything is bought, candidates are cleaned: duplicates including umlaut spellings (ä = ae), seed duplicates, pure numbers, addresses, credential-like strings, phrases longer than 80 characters or 10 words.

## Purchases

Paid expansions use the purchase path of [ADR 0005](adr/0005-seo-purchases.md): a quote with lines and a binding maximum, a confirmation that repeats the maximum and price version, a receipt in the order list. A quote expires after 10 minutes. A changed provider tariff invalidates it.

| Kind       | Supplier request                                                                 | Maximum (DataForSEO list price)       |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------- |
| Metrics    | `keyword_overview`, up to 700 candidates per order                               | 0.012 USD + 0.00012 USD per keyword   |
| Related    | `related_keywords`, `keyword_suggestions` per seed, `keyword_ideas` per 20 seeds | 0.012 USD + 0.00012 USD per row limit |
| Competitor | `ranked_keywords` or `domain_intersection` (gap)                                 | 0.012 USD + 0.00012 USD per row limit |
| AI fanout  | one web-search answer per prompt and model                                       | the model's maximum per request       |

Related keywords and the AI fanout also expand selected candidates (`keys`) instead of the seeds. Each selected keyword is priced on its own, the quote lists them in `subjects`, and each result names it as origin ("related to X"). Every bought candidate keeps the purchase in its provenance (`order`), so the list filters by purchase and counts candidates per purchase.

Metrics measured in the last 30 days are never bought again. A keyword without data is stored as measured too. A competitor analysis that the domain overview bought in the last 30 days is reused for free. The competitor domain is validated as a public domain name and only sent to DataForSEO, never fetched.

New Labs purchases require keyword access on the installation. Competitor and gap requests also require a domain overview allowance covering the requested rows. Before each dispatch the service verifies the original account, grant, tariff, exchange rate and reservation for the current UTC day. Revocation or a profile change preserves verified partial results. Further purchases require a new quote.

AI fanout asks one neutral question per seed in compact mode or three in extended mode. The matrix keeps phrases from different origins separate, even when the words match. `GET /fanout-models` returns the origin in `queryOrigin`.

- **Observed** (`observed`, cell `ok`, source `fanout`) requires query text from a completed search action. A count without query text produces `not_exposed`. A response without a search produces `no_search`. Neither result triggers another purchase.
- **Stated** (`stated`, source `fanout_stated`) means the model suggested queries. Gemini returns structured suggestions without running a web search.

### OpenRouter models for the fanout

With an OpenRouter key, users can select the two standard models in `fanoutStandard`. Additional provider settings do not expand this list. Each model receives at most one paid request per question. Credentials never enter the prompt.

| Model and published rates                                                                 | Input / output USD per million tokens | Maximum USD per question |
| ----------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------ |
| [GPT-6 Luna](https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints)             | 0.10 / 0.50                           | 1.9146                   |
| [Gemini 3.8 Flash](https://openrouter.ai/api/v1/models/google/gemini-3.8-flash/endpoints) | 0.75 / 3.75                           | 0.831972192              |

The [tariff calculation](../packages/core/src/providers/fanout-openrouter.ts) reserves the full context for each model round, including potential cache writes. Luna accounts for long-context surcharges, up to three [Exa searches](https://openrouter.ai/docs/guides/features/server-tools/web-search) in `auto` mode at USD 0.007 each and a [final model round](https://openrouter.ai/docs/guides/features/server-tools). Gemini gets one round with up to 400 output tokens. [Price filters](https://openrouter.ai/docs/guides/routing/provider-selection) bound token prices and disallow a separate flat request fee. Quotes use the stored exchange rate to convert the maximum to euro cents. A changed account or rate requires a fresh quote even if the rounded price stays the same.

Use a dedicated OpenRouter workspace without [BYOK](https://openrouter.ai/docs/guides/overview/auth/byok) or [enforced plugins](https://openrouter.ai/docs/guides/features/plugins). Both can introduce charges outside this calculation. The [key test](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) cannot verify these settings. Never supply a management key here. [Routing metadata](https://openrouter.ai/docs/api/api-reference/responses/create-a-response) can detect BYOK only after dispatch. Missing or conflicting billing evidence keeps the charge open for reconciliation. Compare it with the invoice before placing a new order. Recovery never repeats a dispatched request.

Prices go through the shared price path with the one markup of the sales channel: none for self-hosted installations, 40 % for Connect, 50 % for the cloud. Self-hosted installations pay the supplier price converted with the stored rate. Cloud and Connect quotes answer `unavailable` until discovery has a wallet.

## Running orders

Confirmed orders and the autocomplete collection run in the worker, never in the app process. The confirmation queues the order and its wake-up in one transaction. The worker takes due orders in a fair order across organizations: at most two at a time per organization, two autocomplete collections and four orders per paid provider for the installation. An order runs at most 30 minutes and five attempts.

Immediately before dispatch, the worker verifies that the keywords module is enabled and the person who confirmed the purchase still has write access. It records the request durably and renews the lease. A replacement worker never repeats a recorded request.

For DataForSEO Labs, the worker checks the [response fields](https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live/), including the task ID, path, submitted parameters, market, result counts and costs. For an incomplete or inconsistent response, the worker can query the free [task list](https://docs.dataforseo.com/v3/dataforseo_labs/id_list/) once for a unique matching receipt. This can confirm the bill. Lost results remain unmeasured. An order with verified costs and no delivery ends as `failed`. Partial delivery ends as `partial`.

Without a unique receipt the order remains `unresolved`. The order stops further purchases and AI expansions. Previously delivered queries remain available. The open request’s maximum stays on the installation’s provider ledger and counts against the order budget for 24 hours. The budget hold then expires. `maintain status` lists unresolved orders older than one hour under `discoveryAlerts`.

The amount of an order is the sum of the confirmed provider costs in EUR, rounded up to whole cents once per order and never above the confirmed maximum.

## Limits

Purchases count against the registered limits of the installation (`billing.budget`): per installation, person, organization, customer, workspace or host, in cents or orders, daily, lifetime or parallel. There is no separate discovery budget. Every organization starts with the default monthly limit of the limit definition (50.00 EUR), which owners and admins raise, lower or lift themselves (see [monthly limit](billing-report.md#monthly-limit)). `GET /budget` shows the money limits that apply to the person, how much of each is used, when it resets and whether the person may change it (`canRaise`). A quote names the limit that stops it (`blocking`). Confirmations take the shared locks in the order of every purchase, so two members cannot both use the last allowance. The installation limits of the providers apply in addition.

## Retention

A workspace keeps its 20 newest runs. Starting the 21st deletes the oldest runs without open work. A run can be deleted unless an order is queued, running or still holds money. Quotes are deleted one hour after they expire. Quotes are limited to 20 and live suggestions to 30 per person and minute.

## Saving

Saving adds the chosen candidates to the workspace keywords. Purchased metrics come along as an imported reading with the purchase date, free of charge because the discovery order already paid. A keyword with a newer or conflicting reading keeps its timeline. The answer names how many keywords received metrics. Saved keywords support German and English. A French or Spanish run saves nothing and answers `reason: language_unsupported`. Use the CSV export there.

## Topics and opportunity

Topics are grouped without cost from shared word stems and word pairs, with umlaut folding and stop words. Terms that occur in most candidates and parts of a seed ("auto" and "fotografie" of "autofotografie") do not name a topic. Each topic shows its size, total volume, mean difficulty and an opportunity score.

The opportunity score (0 to 100) weighs search volume (50 %), ease as 100 minus difficulty (35 %) and the own position (15 %: positions 4 to 20 count most, top 3 least). It reads high from 70, medium from 40, otherwise low, and names the next action: load metrics, defend, optimize the page, create content, plan content or monitor.

## Interface contract

The endpoints live under `/api/v1/workspaces/{workspaceId}/keyword-discovery`. They accept JSON bodies only, refuse query strings and require the app's session and access headers. The typed client is `apps/web/src/keyword-discovery-api.ts`.
