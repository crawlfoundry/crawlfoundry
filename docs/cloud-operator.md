# Operate a Cloud installation

For the operator of a dedicated Cloud installation or a Connect relay. Self-hosting needs none of this. No command here contacts a bank, sends money or authorizes a purchase. The CLI checks what an operator confirms. It cannot establish that a contract, licence or tax treatment is valid.

Rules for every step

- The operator must be an active owner of the paying organization with access to all of its workspaces. Commands reject simulation databases.
- Verify issuer, agreement, account and original document independently. Keep originals and the exact submitted files in private operator storage. Use opaque references without names, account numbers, credentials or prompts. The CLI stores SHA-256 digests only.
- After an interrupted reply repeat exactly the same file and IDs. `same` confirms an existing entry. Never retry conflicting evidence with a new ID and never enter an amount again to resolve an unclear result.

`TARGET` below stands for `--home "$INSTANCE" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID"`.

## Install

Use an unused home directory, a dedicated public HTTPS name on port 443 and the matching installer. The mode is written into the initial database. An existing installation cannot change to it.

```sh
node cf.mjs install --home "$INSTANCE" --origin https://cloud.example --mode nginx --offline --cloud --confirm
```

The installation starts without a supplier or credit. A restored installation stays in Cloud mode, starts in quarantine and gets a new epoch. Repeat all approvals below for it.

After creating the first account, enroll the operator's authenticator and keep the recovery codes in separate protected storage. Until the second factor is confirmed, the operator cannot change registration or manage the installation. Keep registration closed during setup.

## Enable keyword metrics

Place two files with mode 0600 in `$INSTANCE/cloud-secrets`. Issue both for this origin and epoch and bind each channel to its approved account.

| File             | Contents and recipient                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `cloud-card`     | The rate card alone. Only the app receives it.                                                                        |
| `cloud-supplier` | The identical card in `card` and an `account` with `login` and `password`. Only the market worker receives this file. |

The card holds the HTTPS `origin`, installation UUID `epoch`, `priceVersion` of at least 2, `validUntil` in UTC milliseconds, decimal string `eurPerUsd`, `riskLimitCents` and the two digests `approvedLoginHash` and `connectLoginHash` (SHA-256 of the lowercase login).

Use different accounts by default. To share one DataForSEO login between Cloud and Connect, set both digests to that login and add `"sharedLogin": true` to the card. Neither change works alone. A reset or depleted supplier balance affects both services. Keep independent agreements, sales switches and budgets. No customer installation receives the supplier password.

1. In either operator panel, select **One login for Cloud and Connect**. The private terminal writes `dataforseo.next` even if neither channel is selling. Review the intended account before promoting this file to `dataforseo` in the private directory. Use mode 0700 on the directory and 0600 on its files.
2. Place the approved `cloud-card` and the complete sales profile `connect-relay` there. For first setup use `"dataforseo": null` in the input template. For rotation the existing login must match. A pairing-only profile is insufficient.
3. Run `node cf.mjs supplier-profiles --directory "$PROFILE"`. This checks the origin, account and tariffs and prepares both service configurations in a new `profiles.next` directory. Discard incomplete output on error. Keep these files private. Only the worker and the relay need their respective credentials at runtime.
4. Close sales and let pending work finish. Back up, verify recovery, apply the full provider selection and restart the relay with its new file. Check both channels independently before reopening them. Never assume that replacing a file revokes a password with the supplier.

```sh
printf '%s\n' '{"cloudMetrics":true}' | node cf.mjs providers --home "$INSTANCE" --confirm
node cf.mjs status --home "$INSTANCE"
```

This replaces the whole provider selection. Check `serviceMode`, `cloudTermsValid`, the market worker and the backup separately. Replacing the original files does not rotate active credentials, so repeat the command. `providers --disable` removes all optional providers. Delivery also needs two `approve-supplier` entries for `keywordMetrics`, one for `wallet` with the organization as recipient and one for `app` with the workspace.

Check the files without starting anything with `node tools/cloud-metrics-lab.ts check "$PRIVATE_DIR"`. `node tools/cloud-metrics-lab.ts rehearse --compose` runs the whole setup with synthetic accounts and refuses every external call.

### Reconcile an invoice after recovery

The new worker cannot query the former account. If `status` shows an old order as `unresolved` under `database.keywordAlerts`, check its reservation and full return after 24 hours. Then match the verified original invoice.

```sh
node cf.mjs reconcile-cloud TARGET --receipt "$FILE" --confirm
```

The file holds `organization`, `workspace`, the original `epoch`, `order` from the alert, `accountId`, `priceVersion`, `eurPerUsd`, `currency` set to `USD` and `item` with `id`, `url`, `status`, `cost`, `datetime_posted` and the full `metadata` of the supplier task. This closes the supplier cost only. Customer balances and measurements stay unchanged.

## Sell to connected installations

[Connect](public/connect.md) lets self-hosted installations buy from the balance of an organization in this Cloud. A separate process, the relay, answers them. It uses the app image and the app role of the database and sees no workspace data. How it works is described in [Connect protocol](connect.md).

**Pair before selling.** For a new relay without supplier accounts, use exactly four fields in the file from step 1. Set `mode` to `pairing-only` and provide `cloud`, `key` and `nextPublicKey` as described below. Complete step 2 and check the versions in step 4. The installation must trust the public key and use the matching Cloud address. Owners can approve links, check status, rotate keys and disconnect. The relay offers no products, prices, models or mail. It makes no supplier requests and reserves no money.

Use this profile before the first sale. It cannot settle earlier orders. Retries for existing purchases receive HTTP 503 until the selling relay returns. Keep that relay and its accounts available for reconciliation. To enable sales, replace the file with the full settings below, omit `mode`, keep the signing key and restart the relay. The agreements, limits and sales approvals in step 3 still apply.

1. Write `secrets/connect-relay` as one JSON object with mode 0600. The relay uses the app image, which runs as UID 1000 and GID 1000 in the supplied Dockerfile. Ensure that this user owns the mounted file inside the container. Account for user namespace mapping on the host. Do not make the file world-readable.

   | Field            | Meaning                                                                                               |
   | ---------------- | ----------------------------------------------------------------------------------------------------- |
   | `cloud`          | HTTPS origin of this Cloud, where owners confirm and top up                                           |
   | `key`            | Private Ed25519 key of the relay, PKCS#8 DER as unpadded base64url. The product pins its public half. |
   | `nextPublicKey`  | Public key of the announced successor or `null`                                                       |
   | `priceVersion`   | Raise it with every change of rate or margin                                                          |
   | `eurPerUsd`      | Exchange rate without the margin, at most five decimals                                               |
   | `rateValidUntil` | Last day of that rate, as a date. After it nothing is sold, so renew the file in time.                |
   | `dataforseo`     | `login` and `password` of the approved DataForSEO account                                             |
   | `openrouter`     | `apiKey` in an object, or `null`                                                                      |

2. Add `templates/connect-relay.yaml` from the package to the Compose files you maintain. The proxy ends TLS for `connect.crawlfoundry.com` and forwards to `127.0.0.1:8360`. The service needs outgoing HTTPS to the supplier. `GET /health` answers 200 when database and settings are ready.
3. Check the agreement locally with `node cf.mjs check-agreement --receipt "$CONTRACT" < agreement.json`. This checks the fields, expiry and readability of the document without Docker or a database. Compare the returned scope with the written terms. The check cannot establish what the supplier agreed to. It records nothing and never opens sales. After approval, record the agreement, set the monthly spending limit and open the sale. The limit also covers installations paired before permanent connections existed. Until it is set they buy nothing new, and orders under way are still settled.
4. Bring the relay and every connected installation at least to the release with the migrations `area_resend.sql` and `connect_unbought.sql` before the first relay key is pinned. An older installation cannot read every reply of this relay. It may also send a request again after its purchase was withdrawn.

```sh
node cf.mjs record-agreement --home "$INSTANCE" --receipt "$CONTRACT" --confirm < agreement.json
node cf.mjs limit-connect --home "$INSTANCE" --euros 500 --confirm
node cf.mjs open-sales --home "$INSTANCE" --channel connect --supplier dataforseo --confirm
```

`agreement.json` holds `channel` set to `connect`, `supplier`, `accountHash` (SHA-256 of the lowercase login), `products`, `uses` with at least `wallet`, `connect`, `app` and `export`, `reference`, `startsAt` and `endsAt` as dates or `null`. The products and uses are listed in [`supplier-contract.ts`](../packages/contracts/src/supplier-contract.ts). With `app` customers keep their data after a disconnection, with `export` they may export it. The command accepts an agreement without these two, but connected installations then buy nothing. Add `api` and `mcp` when programs may buy and read the data, `report` for reports of clients and `reuse` for other websites of an organization. Name only what the supplier has confirmed in writing. The command stores the digest of the contract, never its text. Keep the contract itself, quotes from it and its file number out of the repository, and choose a `reference` of your own.

For a future Connect agreement, use `check-agreement` to review the dates and receipt in advance. Record it only once its first day has begun in UTC. Connect signs rights in the order of recording. If a previous build recorded a future agreement, review the affected installations and signed rights before opening sales. Updating the software does not retract existing signatures.

**Keep the document on your computer.** As an alternative to `record-agreement`, use the matching installer locally. Prepare separate terms for each channel. Set `reference` to a UUID and add the destination's current `epoch` from its `instance.json`. Keep the mapping from UUID to original document private. Check the supplier, account, products, uses and dates against that document yourself. Prepare only current agreements.

```sh
node cf.mjs prepare-agreement --receipt "$CONTRACT" < local-terms.json > prepared.json
```

This offline step reads the document locally and writes one line with the selected fields, target epoch and the document's SHA-256 digest. Review that line against the original. In a separate local step, calculate the SHA-256 digest of the complete reviewed file, including its single final LF.

```sh
sha256sum prepared.json
```

Keep the 64 lowercase hexadecimal digits separately as `REVIEWED_SHA256`. Transfer only the prepared line over your trusted operator connection. On the destination, supply the previously reviewed digest independently. Computing it from the received copy would miss changes during transfer.

```sh
node cf.mjs import-agreement --home "$INSTANCE" --receipt "$REVIEWED_SHA256" --confirm < prepared.json
```

The importer normalizes a missing line ending or a final CRLF to one LF before comparison. This check detects a difference from the reviewed file. It provides no digital signature. The operator confirms the contents. A restored installation needs a new review for its new epoch.

Import leaves spending limits and sales switches unchanged. If sales are already open, a new agreement can immediately allow purchases. Close the channel first if the agreement must stay inactive during review.

Each new sale requires a single current agreement for the selling account and product that covers all four uses. A wallet agreement cannot borrow rights from a revoked or expired agreement. The relay checks eligibility when it lists the product, reserves funds and sends the request.

**To add a use later,** record a second agreement with all products and uses, then end the former one with `end-agreement`. Connected installations learn of it within five minutes if they run this release, and programs then also read what was bought before. Update the relay first. Older installations keep everything in the app.

**When you change the supplier account,** keep the agreement of the former account recorded as long as it covers what was bought with it. Otherwise programs lose access to all data of the affected products.

**After an update from a version without this limit, set it right away.** Installations that are already connected buy again only once `limit-connect` is set. Nobody has to confirm anything again, only an expired offer needs a new one. While the limit is missing, `status` shows `"connectLimit": "missing"`.

The operator receives an e-mail when the limit is missing, at 80 percent and when a purchase was refused because of it. A refused purchase reserves nothing and is closed on both sides without charge. `close-sales` stops new orders at once, orders under way are finished. `end-agreement` ends the agreement. An answer nobody collects is deleted after seven days.

Compare the supplier invoice with these sales using [`check-invoice --grant`](public/invoice-check.md#check-sales-to-connected-installations), one connection at a time.

## Accept payments

Obtain approval of the business agreement, seller obligations and tax treatment first. `approve-cloud-funding` takes the statement's scope fields plus a new `id`, the tariff UUID `accountId`, `priceVersion`, `taxVersion`, `expiresAtMs` and the three digests `agreementHash`, `legalHash` and `taxHash`. The approval ID is `GRANT_ID`.

```sh
node cf.mjs approve-cloud-funding TARGET --receipt "$APPROVAL_FILE" --confirm
node cf.mjs credit-cloud-payment TARGET --grant "$GRANT_ID" --receipt "$PAYMENT_FILE" --confirm
node cf.mjs revoke-cloud-funding TARGET --grant "$GRANT_ID" --confirm
```

Only a payment settled after the approval can credit net cents. Do not log it with `record-payment` first. Revoking stops new spending and funding. Reserved amounts stay tied to their purchase.

On a `connect-cloud` installation use `credit-connect-payment` with the redeemed pairing as `--grant`, `channel: "connect"`, `linked: null` and the `agreement` UUID. The payment must have settled after that pairing was redeemed. Exit 2 with `reconciliation_required` leaves the ledger unchanged.

## Compare a statement

```sh
node cf.mjs check-statement TARGET --receipt "$STATEMENT_FILE"
```

This reads only. One UTF-8 JSON file up to 2 MiB holds at most 5,000 settled lines and 31 days, in EUR cents and UTC milliseconds. `fromMs` is included, `untilMs` is not.

```json
{
  "organization": "10000000-0000-4000-8000-000000000001",
  "workspace": "10000000-0000-4000-8000-000000000002",
  "epoch": "10000000-0000-4000-8000-000000000003",
  "channel": "connect",
  "accountHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mode": "live",
  "currency": "EUR",
  "fromMs": 1797724800000,
  "untilMs": 1797811200000,
  "openingCents": 0,
  "closingCents": 1167,
  "entries": [
    {
      "kind": "payment",
      "reference": "bank-incoming-001",
      "grossCents": 1190,
      "feeCents": 23,
      "bookedAtMs": 1797739200000
    }
  ]
}
```

Amounts are positive. Payments and reinstatements increase the balance, refunds and chargebacks decrease it, the fee is subtracted per line. Never invent a fee, refund or opening balance to match a total. Exit 0 means the statement matches, 2 reports discrepancies and 1 an error. A match cannot find a transaction that is missing from both sources. Check `openHolds` and `debtCents` separately.

## Record refunds and disputes

`record-payment TARGET --receipt "$DOCUMENT_FILE" --confirm` writes one immutable entry. The document repeats the scope fields of the statement and adds a new `id`, the original `paymentId`, `linked` (or `null`), `basis`, `netCents`, `taxCents`, `taxVersion` and, for returns, `cumulativeGrossCents`.

| Kind         | Evidence                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `payment`    | Cloud only and journal-only. `basis: "payment"` with identical `id` and `paymentId`.                                |
| `hold`       | Before a return, with `voluntary` or `dispute`, its own case reference and zero fee. Locks the available paid part. |
| `release`    | Cancelled refund or resolved dispute. Same basis and amounts as the hold, its UUID as `linked`.                     |
| `refund`     | `voluntary` needs the matching hold. `mandatory` only for documented compulsory returns.                            |
| `chargeback` | Confirmed loss with `dispute`. Link an open hold and record the dispute fee in `feeCents`.                          |
| `reinstate`  | Fully reversed loss with the chargeback UUID as `linked`. Cannot reinstate a refund.                                |

Enter only the new difference. `cumulativeGrossCents` is the total after this movement and determines the rounded net amount. Debt from a compulsory return blocks new spending while an open order can finish.

## Continue a Connect book after recovery

If only the local side was restored, pair it again and never submit the payment again. On a recovered `connect-cloud`, retire the original for this destination, resolve open orders, holds and disputes on it before the final backup and pair the same payer, account and agreement again.

```sh
node cf.mjs continue-connect-book TARGET --grant "$NEW_CLOUD_GRANT" --receipt "$COMPLETE_STATEMENT" --confirm
```

The file is a statement with the destination `epoch`, the previous `sourceEpoch` and `agreement`. Each line adds `id`, `paymentId`, `netCents`, `taxCents`, `taxVersion` and `evidenceHash`. It covers every movement since the first payment, without the 31-day limit. If the book does not fit or anything differs, it stays locked. [ADR 0015](adr/0015-connect-recovery.md) explains the limits.

## Approve model orders

`maker_instruction` delivers one proposal for one task through the API. It is off by default and has no schedule. The seller approval covers one workspace, one fixed model and at most 24 hours. Verify the seller approval, the model terms and the customer disclosure in this order.

```sh
node cf.mjs approve-agent-seller TARGET --receipt SELLER --receipt MODEL --receipt DISCLOSURE --confirm < terms.json
node cf.mjs revoke-agent-seller TARGET --grant SELLER_ID --confirm
```

`terms.json` holds `id`, `epoch`, `organization`, `workspace`, the funding `approvalId`, `accountId` and `accountVersion` of the tested model setting, `maximumCents`, `expiresAt`, `model` (see [`agent-contract.ts`](../packages/contracts/src/agent-contract.ts)), `channel` set to `cloud` and `product` set to `maker_instruction`.

1. `POST /api/v1/workspaces/{workspaceId}/tasks/{packageId}/cloud-instruction` with `{"quote":true}` reserves nothing. The offer lasts five minutes and is capped at 500 cents.
2. Show payer, site, revision, model, unit prices, exchange rate, markup, budget, maximum and expiry, together with the originals behind `modelHash` and `disclosureHash`. Only the goal and the acceptance criteria go to the model.
3. After consent send the unchanged `proof`, `expiresAt`, `maximumCents`, `modelHash` and `disclosureHash` with `confirmed: true`, `allowModelTransfer: true` and a new UUID as `key`. Reuse key and payload after a failed transmission.

Only a saved proposal with a matching receipt charges the wallet. Without a proposal the operator carries the cost. Unclear cases stay on hold until [the receipt is reconciled](public/invoice-check.md).

## Welcome credit

The campaign starts off. In a hosted Cloud, open **Settings → Registration → Starting balance**. Before enabling it, set an overall budget and daily and monthly limits. Each new claim reserves room for both €5 stages. The second stage requires a successful top-up of at least €10 in net credit within 30 days. Saving the settings does not credit existing accounts. `welcome-owner` records that one person owns the accounts of a Cloud, relay and local installation. It returns a `binding` first and needs `--binding HASH --receipt FILE --confirm` after the review. It credits nothing.
