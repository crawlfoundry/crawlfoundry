# Keyword discovery

[Deutsch](de/keyword-recherche.md) · [Providers](providers.md) · [Web suggestions](autocomplete.md) · [Purchases](adr/0005-seo-purchases.md)

Keyword discovery turns 1 to 20 seed terms into a list of candidates for one market and language (German, English, French or Spanish). Each research run is stored in the workspace with a number, can be reopened and extended with further seeds. Every candidate keeps where it came from: the source, the seed, the expansion group, the AI prompt and model or the competitor domain.

## Free sources

Starting a run collects at once, without cost:

- **Saved keywords** of the workspace in the same market that contain the seed. Their fresh metrics (30 days) are reused.
- **Search Console** queries of the workspace that contain the seed, when the Search Console module is on.
- **Site audit** page titles of the latest audit, split at separators.
- **Autocomplete** in groups: base, question words for the language, prepositions, modifiers and optionally the alphabet. The runner in the app process asks the configured source at most four times per second and stores each answer for 7 days in an installation-wide cache. The cache key is a hash of the source, the folded phrase, market and language. It holds no workspace or person. Failed lookups mark the source as partial and the rest of the run continues.
- **People also ask** is not stored with search result readings yet. The source reports `not_stored`.

Starting a run sends the seed expansions to the configured autocomplete source. Live suggestions while typing use a separate endpoint with the base lookup only, the same cache and at most 30 uncached lookups per person and minute. The interface must show the destination before it sends typed text.

Before anything is bought, candidates are cleaned: duplicates including umlaut spellings (ä = ae), seed duplicates, pure numbers, addresses, credential-like strings, phrases longer than 80 characters or 10 words.

## Purchases

Paid expansions use the purchase path of [ADR 0005](adr/0005-seo-purchases.md): a quote with lines and a binding maximum, a confirmation that repeats the maximum and price version, a receipt in the order list. A quote expires after 10 minutes. A changed provider tariff invalidates it.

| Kind       | Supplier request                                                                 | Maximum (DataForSEO list price)       |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------- |
| Metrics    | `keyword_overview`, up to 700 candidates per order                               | 0.012 USD + 0.00012 USD per keyword   |
| Related    | `related_keywords`, `keyword_suggestions` per seed, `keyword_ideas` per 20 seeds | 0.012 USD + 0.00012 USD per row limit |
| Competitor | `ranked_keywords` or `domain_intersection` (gap)                                 | 0.012 USD + 0.00012 USD per row limit |
| AI fanout  | one web-search answer per prompt and model                                       | the model's maximum per request       |

Metrics measured in the last 30 days are never bought again. A keyword without data is stored as measured too. A competitor analysis that the domain overview bought in the last 30 days is reused for free. The competitor domain is validated as a public domain name and only sent to DataForSEO, never fetched.

The AI fanout asks every chosen model a neutral question per seed (compact) or three (extended), with its built-in web search. OpenAI, Gemini and Anthropic report the searches they ran. Those searches become candidates. OpenRouter and Perplexity report sources but no search text, so their cells read `not_exposed`. Answers are data: they never change what the runner does, and no key is part of a prompt. Each request reserves its maximum on the installation limit of the provider before it is sent and settles the reported cost afterwards.

Self-hosted installations pay the supplier price converted with the stored rate, without a markup. Cloud channels are not offered yet.

## Budget

Each organization has a monthly discovery budget, 50 € unless owners or admins change it. A confirmation that would exceed the remaining budget is refused. Confirmations of one organization are serialized, so two members cannot both use the last allowance. The installation limits of the providers apply in addition.

## Topics and opportunity

Topics are grouped without cost from shared word stems and word pairs, with umlaut folding and stop words. Terms that occur in most candidates, usually the seed, do not form a topic. Each topic shows its size, total volume, mean difficulty and an opportunity score.

The opportunity score (0 to 100) weighs search volume (50 %), ease as 100 minus difficulty (35 %) and the own position (15 %: positions 4 to 20 count most, top 3 least). It reads high from 70, medium from 40, otherwise low, and names the next action: load metrics, defend, optimize the page, create content, plan content or monitor.

## Interface contract

The endpoints live under `/api/v1/workspaces/{workspaceId}/keyword-discovery`. They accept JSON bodies only, refuse query strings and require the app's session and access headers. The typed client is `apps/web/src/keyword-discovery-api.ts`.
