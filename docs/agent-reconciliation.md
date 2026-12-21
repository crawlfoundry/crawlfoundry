# Reconcile a held model call

[Deutsch](de/agent-reconciliation.md)

The local installation operator must also be an active owner of the organization with access to every workspace. Inspect up to 50 held runs in one workspace.

```sh
node dist/cf.mjs agent-receipts --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID"
```

Match the run and call reference to one original provider statement. Check the account, model, time (UTC milliseconds), amount and currency. The reference identifies the local reservation. A matching time alone is insufficient. Leave the hold open if the match is ambiguous, the original tariff is missing or the provider cannot confirm the outcome. Never send another model request to resolve a hold.

Save a private `match.json` with these five fields. Replace the illustrative values with the exact IDs and USD amount. Use a provider-issued identifier unique to that call. Only explicit confirmation of no charge permits `"outcome": "not_charged"` with `"amountUsd": "0"`.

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

Keep the original file privately. The CLI hashes one document per call (up to 16 MiB). The operator verifies authenticity and contents manually. The hash identifies the document. It cannot verify the issuer. The journal stores the hash, match, operator, time and amounts. The original stays local.

The result shows operator cents for this call and customer cents for the whole run, including earlier rounds. The run ends as failed. Reusing the same match and file returns `same`. Conflicting evidence, reused receipt IDs or amounts above either reservation leave the hold open.

## Automatic matching of a verified original

Only use agent-receipts with --receipt FILE --confirm after verifying the issuer and the unique call ID. The original must already contain exactly these UTF-8 JSON string fields (maximum 4096 bytes): organization, workspace, accountId, model, ref, externalId, currency (USD), outcome and amountUsd. Never add local IDs yourself. The matcher takes runId from the pending list. Missing or ambiguous evidence leaves the reservation open. A repeat after settlement has no pending match.

For new OpenRouter responses, `externalIdSha256` is the SHA-256 fingerprint of the original generation ID in UTF-8. `reportedUsd` is the supplier's reported cost when available. Any supplied statement must agree with both fields when present, even when two different amounts round to the same cent. The local `ref` is never sent. A fingerprint alone cannot request a status from the supplier. If the response was lost, do not infer identity from timestamps, tool IDs or costs. Use [check-invoice](invoice-check.md) for ordinary invoice checks.
