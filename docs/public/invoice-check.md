# Check provider invoices

As the operator of an installation you can compare what providers charged with what Crawl Foundry recorded. The check reads only. It never calls a provider and never changes an amount. You must be an active owner of the organization with access to all its websites, and the installation must be running.

## Prepare the invoice

Create a UTF-8 file with every line of the provider for the period, including failed requests that were charged. The values below are examples.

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

- `provider` is `dataforseo`, `openai`, `gemini`, `anthropic`, `perplexity` or `openrouter`.
- `externalId` is the original ID of the task or answer at the provider. Never derive it from a date or an amount. A task for several keywords is one line.
- `fromMs` counts, `untilMs` no longer does, both in UTC milliseconds. The time of the order decides, not that of the receipt.
- Amounts are exact decimal numbers including the base fee. Give `baseFeeUsd` only if the provider lists it separately. Leave out deposits.
- Checks under [Tools](tools.md) that belong to no website need a file of their own. Add `"checks": true` and name any website of the organization as `workspace`. The file then contains only the lines of these checks.
- Purchases from your [balance at Crawl Foundry](connect.md) do not appear. No provider bills you for them, you find them under **Settings** → **Operator** → **Providers** → **Connect**.
- One check covers at most 31 days, 500 orders, 5,000 lines and 2 MiB.

## Run the check

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$INVOICE_FILE"
```

Exit code 0 means that everything agrees, 2 that something needs to be checked and 1 that the command failed. Keep the file and the output private.

| Finding                                                                        | What to do                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `missing_invoice`, `missing_receipt`, `duplicate_invoice`, `duplicate_receipt` | Check period and original IDs. Never offset lines that do not belong together. |
| `amount`, `fee`, `invoice_total`, `order_total`, `conversion`, `ceiling`       | Compare amount, base fee, approved maximum and the exchange rate of that time. |
| `row_amount`                                                                   | The amount does not match the number of rows delivered.                        |
| `wallet`, `reservation`, `receipt`                                             | Compare bookings and reserved amounts with the original receipt.               |
| `pending`, `unknown`, `batch_only`                                             | Repeat the check once there is a receipt. Never buy again to resolve it.       |

Only amounts reported by the provider count as proven. Estimates and reserved maximums never fill a gap. Older entries may lack an ID or an amount and then stay open. If the provider confirms a lower final price later, the check uses it, but it does not prove a refund.

## Check sales to connected installations

If your installation sells to others through [Connect](connect.md), their purchases are on your provider invoice too. Each connection is checked on its own, and only for the organization you are an active owner of.

1. Run the check without a connection first. `connections` lists every connection of the organization that bought something in the period, with its ID in `grant` and its name.
2. Create a separate file for each connection with only its lines and add its ID as `grant`.
3. Run the check with `--grant`.

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --receipt "$INVOICE_FILE"
```

- An order can contain several answers. It appears once, with one provider line per answer and one price that is rounded for the total only.
- Leave out lines without a cost. Include every answer the provider charged for. For texts and agent runs, the buyer pays only for collected answers, even if the order closed early.
- An order with an unknown outcome is `pending`. If the invoice has a line for it, that line appears as `missing_receipt`, because its ID never arrived.
- Ended and renewed connections can still be checked, also after a change of keys. If a new connection received a new ID, `connections` lists both.

## Fetch missing results

If the connection broke, the provider often still has the result. This command fetches it for up to 30 days. It buys nothing and changes no limit. Copy the full `ref` of the order from the output of the check.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$ORDER_REF" --confirm
```

| Entry in `source` | Option         | Effect                                                                         |
| ----------------- | -------------- | ------------------------------------------------------------------------------ |
| `keyword`         | none           | Fetches missing rankings and search results.                                   |
| `keyword`         | `--review-all` | Also checks existing results and their final prices.                           |
| `area`            | `--area`       | Fills missing points of a ranking map and checks their prices.                 |
| `discovery`       | `--discovery`  | Finds only the amount. The result of keyword research cannot be fetched again. |

`saved` counts new measurements, `partial` incomplete ones, `unavailable` gaps that remain and `unconfirmed` amounts without proof. The original account and its approval must still be valid. Existing measurements are never overwritten. If the command was interrupted, wait five minutes and look at the order first. Then repeat the check for the period.

## Settle an open agent call

If Cloud stops an agent request before sending it and neither side incurs a charge, the check verifies the release of the reserved credit. It expects no provider receipt. Any invoice line without a matching receipt still appears as `missing_receipt`.

If the answer of the model provider was lost, the amount stays reserved. List up to 50 open runs of a website.

```sh
node dist/cf.mjs agent-receipts --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID"
```

Find exactly one receipt at the provider that matches account, model, time and amount. A matching time alone is not enough. `externalIdSha256` is the SHA-256 value of the original ID, `reportedUsd` the reported amount, both if known. If in doubt, leave the amount reserved. Save the match as `match.json`.

For `walletSale: true`, also include the verified `accountId` and `model` in the match. After 24 hours the customer pays €0 and the operator reservation stays open.

```json
{
  "runId": "<run UUID>",
  "ref": "<call UUID>",
  "externalId": "<provider receipt ID>",
  "outcome": "charged",
  "amountUsd": "0.10"
}
```

```sh
node dist/cf.mjs reconcile-agent --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$ORIGINAL_FILE" --confirm < match.json
```

Use `"outcome": "not_charged"` with `"amountUsd": "0"` only if the provider expressly confirms it. The original may have up to 16 MiB and stays with you, only its fingerprint is stored. The run then ends as failed. The same match twice returns `same`. Contradictory receipts and amounts above the reservation change nothing.

If the original is itself a JSON file with exactly the fields `organization`, `workspace`, `accountId`, `model`, `ref`, `externalId`, `currency`, `outcome` and `amountUsd`, `agent-receipts` with `--receipt FILE --confirm` finds the matching run itself. Never add these fields to a file yourself.
