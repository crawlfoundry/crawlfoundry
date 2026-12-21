# Written seller approval for a Cloud model order

This approval covers only `maker_instruction` on a dedicated `cloud` installation. It permits an offer for one workspace and one fixed model. It starts no run and posts no charge. The [Cloud funding approval](bank-statements.md) and confirmation of each order remain separate requirements.

## Check the documents and scope

The active installation operator must be an owner with access to every workspace in the organization. Verify three separate originals in this order.

1. Written seller approval covering the workspace, product, ceiling and time window.
2. Model terms allowing the intended use of this account and model.
3. Customer disclosures matching the offer.

Independently verify the issuer, validity and contents. Keep the originals private. Supply three regular local files of 1 byte to 16 MiB each. They must have different SHA-256 digests. A digest identifies a file version and cannot authenticate the issuer. Exclude credentials, account logins and model keys.

Prepare a private `terms.json` with exactly these fields. Replace the placeholders and sample numbers. Set `expiresAt` to a future UTC Unix timestamp in milliseconds, at most 24 hours ahead and no later than the funding approval expiry.

```json
{
  "id": "<new seller approval UUID>",
  "epoch": "<current installation UUID>",
  "organization": "<organization UUID>",
  "workspace": "<workspace UUID>",
  "approvalId": "<active Cloud funding approval UUID>",
  "accountId": "<grantId of the tested OpenRouter profile>",
  "accountVersion": 3,
  "maximumCents": 500,
  "expiresAt": 1800000000000,
  "model": "anthropic/claude-opus-5.5",
  "channel": "cloud",
  "product": "maker_instruction"
}
```

Use the tested model setting version for `accountVersion` and the exact [platform model ID](../packages/contracts/src/agent-contract.ts) for `model`. Payment details belong to the separate funding approval. `maximumCents` limits each order to an integer amount from 1 to 1,000,000 EUR cents. The actual offer remains subject to the brief and a 500-cent cap. The model budget and wallet must cover it.

## Approve and revoke

Run the command locally. The order of the files determines which digest belongs to each document. The CLI passes the digests and reviewed fields to the local operator process. The originals and paths stay on the host.

```sh
node cf.mjs approve-agent-seller --home DIR --email OPERATOR --organization ORG --workspace SITE \
  --receipt SELLER --receipt MODEL --receipt DISCLOSURE --confirm < terms.json
```

`approved` confirms the approval. If the connection drops, repeat the unchanged request with the same ID and originals. `same` confirms the existing approval. A workspace can have one active seller approval at a time.

Revoke using the seller approval `id`. Funding has its own revocation procedure.

```sh
node cf.mjs revoke-agent-seller --home DIR --email OPERATOR --organization ORG --workspace SITE \
  --grant SELLER_ID --confirm
```

`revoked: true` confirms revocation. A `false` result means no matching open approval changed. Verify the IDs and the last confirmed state. Use a new ID after a change of documents or model account. [Reconcile](agent-reconciliation.md) any outstanding charges separately.
