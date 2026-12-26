# Keyword discovery

[The guide for users](public/keyword-discovery.md) covers sources, prices and limits. This page holds what the code does not show at one place.

## Interface contract

The endpoints live under `/api/v1/workspaces/{workspaceId}/keyword-discovery`. They accept JSON bodies only, refuse query strings and require the session and access headers of the app. The typed client is [`keyword-discovery-api.ts`](../apps/web/src/keyword-discovery-api.ts). Runs are addressed by their number inside the workspace.

- A purchase needs a quote and a confirmation that repeats maximum and price version. A quote expires after 10 minutes. A changed supplier tariff invalidates it.
- Every bought candidate keeps the order in its provenance, so the list filters and counts by purchase.
- A quote for related keywords names the keywords it expands in `subjects` and the others in `omitted` with a reason: `purchase` (one purchase takes no more) or `run` (the research could not store more rows). Without `limit` the server picks up to 100 rows per request, fewer when the run is almost full.
- `estimatedCents` is a typical cost of AI questions. Only `maximumCents` is binding.
- An order reports `progress` with its answered and planned requests.
- `GET /budget` names the limits that apply to the person. A quote names the one that stops it in `blocking`.
- `GET /fanout-models` separates queries a model really sent (`observed`) from queries it only suggested (`stated`). Neither an answer without a search nor a missing query text triggers another purchase.
- A French or Spanish run cannot be saved to the workspace and answers `language_unsupported`. Its export works.

## Running orders

Confirmed orders and suggestion lookups run in the worker, never in the app process. The confirmation queues the order and its wake-up in one transaction. The worker takes due orders fairly across organizations: at most two per organization, two suggestion collections and four orders per paid supplier for the installation. An order runs at most 30 minutes and five attempts, and sends its last request within 25 minutes. The next order of the run buys only requests without stored rows.

1. Before dispatch the worker checks the module, the access of the person who confirmed, account, tariff and today's reservation. One free look at the account covers the requests of the next minute, as long as its balance covers all of them.
2. It records the request durably and renews the lease. A replacement worker never repeats a recorded request.
3. It checks the answer against the submitted parameters. A term without observations is a delivered, empty answer. A term the supplier refuses costs nothing and the order goes on. For an incomplete answer it asks the free task list for the matching receipt, three times within a few seconds if it is not listed yet. That can confirm the cost. Lost results stay unmeasured.
4. Verified costs without a delivery end as `failed`, a partial delivery as `partial`. Without a receipt the order stays `unresolved` and sends none of its remaining requests.

An unresolved maximum counts against the budget for 24 hours and stays on the supplier ledger until it is reconciled. `maintain status` lists such orders under `discoveryAlerts`. The charged amount is the sum of the confirmed costs, rounded up to cents once per order and never above the maximum. A late reply can still record its cost once. It never adds measurements.

The maximum of an AI question is four rounds of 96,000 input tokens and the answer limit, plus three searches. The request carries the same ceilings: a step limit, a spend limit that leaves room for the last round, a price limit and a byte limit of the question.

## Cleanup

A website keeps its 100 newest runs, pinned ones (at most 50) in any case. A removed run waits 30 days in the trash (`keyword_trash.sql`). Its final deletion keeps workspace, time, amounts, exchange rate and a fingerprint of the supplier ID for [invoice checks](public/invoice-check.md). It keeps no search terms, prompts, answers or user IDs.
