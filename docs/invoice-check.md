# Compare supplier receipts with local charges

[Deutsch](de/rechnungsabgleich.md)

Use the installed CLI while the installation is running. The installation operator must be an active organization owner with access to every workspace. Each command checks one workspace. It reads a consistent snapshot, never calls a supplier and never books, releases or reimburses money.

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$INVOICE_FILE"
```

## Prepare the statement

Verify the issuer and account yourself. Retain the originals privately. Prepare one UTF-8 JSON file with all supplier lines for the selected orders, including any billed failures. Use the actual provider task, generation, response or message ID. Never derive one from a date, an amount or a local request ID. Use a single line for a task shared by several keywords. The following example is fictional.

```json
{
  "organization": "df456675-e0bd-4af6-b91d-93dee9f06183",
  "workspace": "b846bca9-0ef6-439a-9818-c9e8e19d6450",
  "fromMs": 1796083200000,
  "untilMs": 1798761600000,
  "currency": "USD",
  "totalUsd": "0.01296",
  "items": [
    {
      "provider": "dataforseo",
      "externalId": "e3b457c0-9ba9-42e5-9d62-52cd6077cf5c",
      "amountUsd": "0.01296",
      "baseFeeUsd": "0.012"
    }
  ]
}
```

- Use `dataforseo` for market, keyword, local ranking and Google AI tasks. Other services are `openai`, `gemini`, `anthropic`, `perplexity` and `openrouter`.
- Include admissions at or after `fromMs` and before `untilMs` in UTC Unix milliseconds. For AI use the run start or creation time. A later receipt belongs to the original order. Split larger windows. Limits are 31 days, 500 local orders, 5,000 lines and 2 MiB.
- USD amounts are exact nonnegative decimal strings with up to 18 fractional digits. No tolerance applies. Include the fixed request fee in the amount. Supply `baseFeeUsd` only if itemized. The app checks it separately against the saved tariff. The EUR charge uses the recorded rate rounded up once to cents per billed unit or order. Funding fees and account top-ups are separate.
- Keep the file and output private. The container receives only scope, email and interval. The output shows amounts and SHA-256 fingerprints of UTF-8 IDs. The file fingerprint identifies the input bytes. It cannot authenticate the issuer.

For self-hosted keyword rankings and search results billed directly by the supplier, use the final USD amount for each task. A shorter result can cost less than the initial receipt shows. When a later retrieval confirms a lower positive price for the same task, Crawl Foundry records it separately. The comparison uses that price and keeps the original price for all other tasks. It converts the order total at the original rate and rounds up once to whole EUR cents. The original receipt, budget usage and wallet entries stay unchanged. A lower price does not establish a refund.

## Read the result

Exit 0 means the supplied lines and available evidence agree. Exit 2 requires review. Exit 1 indicates an invalid command or a failed check. The organization-wide wallet check compares both balance and reservations with the [ledger](adr/0004-eur-ledger.md). Each order also checks reservation, capture and release. A release only returns part of a hold. It says nothing about a supplier refund.

| Finding                                                                        | Action                                                                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `missing_invoice`, `missing_receipt`, `duplicate_invoice`, `duplicate_receipt` | Check the selected scope and each original ID. Do not offset unrelated rows.                                     |
| `amount`, `fee`, `invoice_total`, `order_total`, `conversion`, `ceiling`       | Compare the exact supplier amount, included fee, confirmed maximum and original exchange rate.                   |
| `wallet`, `reservation`, `receipt`                                             | Inspect ledger entries, budget holds and the original evidence.                                                  |
| `pending`, `unknown`, `batch_only`                                             | Repeat against the same file after obtaining evidence. Never resubmit the purchase to resolve a missing receipt. |

## Evidence limits

For new agent calls, visibility checks, Explorer answers and Discovery requests, use the original supplier ID as `externalId`. Each agent round and each separately submitted search or follow-up has its own receipt. The server compares SHA-256 fingerprints of the exact UTF-8 IDs. The comparison needs no prompts, keywords, answers or API keys. Only reported amounts count toward verified USD. Token estimates, EUR charges and reserved maxima cannot fill in missing values. Earlier records can lack an ID or an amount.

For organic search orders the [task list](https://docs.dataforseo.com/v3/serp/id_list/) can initially show only acceptance at the maximum price. Final reconciliation reads a period of up to 24 hours after dispatch. The original submission must still fall within the narrow order window. The list may show the result path only for a completed task with matching identity and original submission metadata. A pending status, ambiguous match or full page cannot settle the order.

After an interrupted Discovery purchase, the worker can request a free statement through `id_list`. This read uses a separate POST with a time window. A unique matching tag, endpoint, original request fields, terminal status and amount within the approved maximum can establish the cost. The live result stays unavailable. The worker never resends the purchase. Visibility recovery additionally requires the matching final `task_get` response. When a listing has 19 to 24 fractional digits, a difference of at most 10⁻¹⁸ USD from a positive final receipt is allowed only for this lookup. The comparison uses the exact final USD. The invoice file itself has no such tolerance.

Local ranking batches can retain only the final batch total after a discount. Individual task amounts then remain unverified. Use the [agent receipt procedure](agent-reconciliation.md) separately for verified held calls. No check can establish transactions missing from both sources.

## Recover missing rankings

An operator using the direct account configured in the installation can re-read [retained DataForSEO tasks](https://docs.dataforseo.com/v3/serp/google/organic/task_get/advanced/) for up to 30 days after submission. This requires an active installation, a settled interactive ranking or search order, the original workspace and account, and a valid mandate. Select the internal order ID from the reconciliation and verify the site before confirming.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$ORDER_ID" --confirm
```

The one-shot worker retrieves missing results by GET. It places no new order and leaves the original payment and spending limits unchanged. Only a contiguous sequence of verified positions counts. A partial response says nothing about rankings beyond its last verified position. Results for a corrected search term cannot replace the original search. Live calls without stored tasks are ineligible.

Add `--review-all` to verify existing tasks too. The worker reports usable responses in `checked`, new observations in `saved`, those with incomplete depth in `partial` and missing observations in `unavailable`. The review reports newly confirmed lower final prices in `adjusted` and tasks without a confirmed positive amount in `unconfirmed`. A free GET does not establish a refund. Reconcile the period again afterwards. If interrupted, inspect the stored state first. The review lease expires after five minutes.

## Recover missing area points and final prices

For a settled self-hosted area measurement use the internal **run ID** from the `area` section of the reconciliation. Schedule IDs and external ticket IDs are ineligible. Check the organization, workspace, account and time period before confirming. The options `--area` and `--review-all` are mutually exclusive.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$AREA_RUN_ID" --area --confirm
```

The command handles exactly one fully dispatched run less than 30 days old. Its approval, permissions, original direct account and rates must remain valid. The worker uses GET on up to 100 original tickets, prioritizing missing results. It can also check the price of an existing point. It fills only empty slots in the original document. Existing ranks, observation time, original receipt, budget usage and schedule stay intact. The command creates no purchase, replacement order or follow-up date.

The submitted amount bounds the risk. Status codes `20100`, `40601` and `40602` leave the task pending. After 24 hours automatic polling ends. A valid measurement can still be saved when GET reports zero. The invoice stays pending until every ticket has a verified final price.

For older runs without individual GET evidence, use the same command even if all points have been delivered. Each original ticket must match its point and the original batch amount must equal the sum of the submitted prices. An ambiguous historical discount cannot be attributed to an individual ticket. A price-only check leaves the document and its version untouched.

Only a matching `20000` response with a positive amount at or below the submitted price confirms a ticket. The worker records a late confirmation separately, once. A conflicting amount cannot replace a confirmed price. Run the invoice check again after recovery. It converts the sum of confirmed USD amounts once for the whole order. A price check alone does not increment `saved`.

Ambiguous matches remain unresolved. When removing URL parameters makes two addresses identical, the result stops immediately before the second address. If ranks 6 and 9 collide, the verified ranks 1–8 remain. The `partial` count covers newly added points below the requested depth. The `unavailable` count covers remaining gaps. After interruption inspect the run and wait for the five-minute lease to expire before repeating the command if necessary.
