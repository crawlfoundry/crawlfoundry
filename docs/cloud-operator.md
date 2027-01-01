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
   | `mail`           | Optional [Connect email](#connect-email) account. Omit to keep delivery off.                          |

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

## Connect email

Install the mail migrations on the Cloud and update the relay before updating installations. Legacy clients receive the original boolean reply to `mail-ready`. New clients request the list with `templates: true`. Mail calls use no balance, reservation or sales approval. Pairing-only mode offers neither.

1. Verify a separate sending domain in Resend, outside `get-crawlfoundry.com`. Set up SPF, DKIM and DMARC. Disable click and open tracking. Restrict a separate sending key to that domain. Keep Cloud and operator mail on their own account.
2. Forward HTTPS requests for `/v1/mail/block`, `/v1/mail/unsubscribe/*` and `/v1/mail/webhook` to the relay. Pass the original webhook body and the three `svix-*` headers unchanged. Disable request body, authorization header and mail URL logging at the proxy and tracing service. Allow outbound HTTPS to `api.resend.com`.
3. Configure the Resend webhook on the relay origin at `/v1/mail/webhook` for `email.sent`, `email.delivered`, `email.bounced`, `email.complained` and `email.suppressed`. Use a dedicated endpoint and synchronize both clocks. Signatures expire after five minutes. Duplicate IDs have no effect.
4. In the full relay profile add `mail` with `origin` (public HTTPS relay origin), `sender` (verified mailbox), `apiKey` (send only), `webhookSecret` (endpoint signing secret) and `addressKey` (32 independent random bytes as 64 lowercase hex characters). Back up the address key securely and keep it stable across replicas and restores. Losing it breaks suppression, recipient limits and block links. Restart the relay. Legacy SMTP profiles alone leave mail off.
5. Check the Cloud operator mailbox, its independent outgoing mail and the worker sweep. As `cf_migrate`, record the daily maximum in messages and a short operator reference. Pick a limit within the provider quota. The default and example use 1,000 messages per UTC day. Set at least two and leave room for multiple payers. After a restore explicitly reopen the new epoch.

```sql
SELECT billing.set_connect_mail(true,1000,'ops-approval');
```

Use `billing.set_connect_mail(false,1000,'ops-stop')` to close all new mail immediately. For one link use `billing.set_connect_mail(false,NULL,'ops-pause',:grant_id)` and resume with `true`. Review the decisions in `billing.connect_mail_control` ordered by `id`. These switches leave purchases unchanged.

For invitations and transfers, allow outbound DNS and HTTPS on port 443 to public installation hosts. Forward GET `/.well-known/crawl-foundry-origin` and the `X-Crawl-Challenge` header unchanged on the installation. Do not cache or redirect this request. Set the same public origin on the app and market worker. The signed `origin` call negotiates link templates separately. Refresh after changing the address. Proof expires after 15 minutes. The installation limits challenges to 30 per network per minute. A local or unreachable address leaves manual sharing available.

At 80% the relay alerts the operator. Limits include uncertain submissions.

- All deliveries together have a UTC daily ceiling of 200 per paying organization or 80% of the configured total rounded down, whichever is smaller. All its installations count together. Until a live, undisputed top-up without a refund is at least seven days old the payer ceiling is 20 and new payers cannot use the last 20% of the global limit. Each payer can open up to ten active installation links. Existing links remain valid.
- Account mail has a UTC daily ceiling of 20 per installation in the first seven days of a link, then 100. Reserve eight of 20 messages for password resets, address changes and invitations including transfers. Per recipient allow one every 45 seconds and ten codes or five other messages per rolling 24 hours per installation. The combined cap is 20 codes per payer, 50 codes across payers and 20 across installations for other messages. Count codes separately from other account messages. For comparisons only, ignore case and plus tags, fold Googlemail into Gmail and ignore dots for Gmail.
- Invitations, transfers, receipts, report questions and report links share a payer limit of 20 per UTC day, reduced to five for payers without a qualifying top-up. They also count toward the installation and overall limits. The recipient limits apply separately to this group, with at most three unanswered invitations or transfers per payer and address, twelve overall, in 30 days. Receipts and reports do not use unanswered slots. A report question requires a verified origin. Allow at most 20 new questions per organization per UTC day and one per address in 30 days. Only a signed choice submitted within 14 days enables reports for that agency and domain. A refusal survives a change of agency name. A signed answer or acceptance of the emailed invitation or transfer frees its slot.
- Activity and operator notices retain their separate 50 per connection and payer per UTC day, including ten slots reserved for warnings. Unsubscribing affects only these notices.
- Registration, invitation codes and address changes allow three attempts in 15 minutes. Reset codes last 24 hours and work without the requesting browser. Only the latest three work. Each group allows ten requests per address in 24 hours and, with trusted visitor addresses, three per address and network. Connect retries valid codes and invitations after temporary throttling with the same event ID.
- Within seven days, two complaints or more than 10% permanent bounces on at least 20 messages pause that payer across links. Review the operator notice and the latest decision for `payer_id` in `billing.connect_mail_control`. After resolving the cause, run `SELECT billing.resume_connect_payer(:payer_id,'ops-review')` as `cf_migrate`. This starts a new observation period. Individual address blocks and manual link pauses remain in force.

A block applies across Connect. The signed link in a message can add or undo a recipient block for 30 days. Only signed feedback matching a relay dispatch can block an address after a permanent bounce, complaint or suppression. Temporary or unclassified bounces do not block. Ignored signed events return HTTP 200. A storage failure returns HTTP 503 for redelivery. Investigate `connect.mail_feedback_failed` promptly. Resend receives the address and message, including any code, with 30 days of retention.

After verifying the recipient’s request and resolving any delivery issue with Resend, use the relay helper `addressMac(addressKey, address)` in a trusted process. As `cf_migrate`, bind only that digest to `SELECT billing.unblock_connect_mail($1)`. A true result means a block was removed. Keep the key and address out of SQL, shell history and logs. A separate notice unsubscribe stays in place.

An uncertain submission counts against the limit. Check `billing.connect_send.confirmed_at` for signed provider confirmation. Never resubmit the message to settle a missing response. The original signed outcome remains stable. The sweep removes delivery records after 30 days, retaining only an opaque replay fingerprint and result for each active grant. Address blocks persist as keyed digests. Check provider retention and privacy terms before enabling delivery.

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

## Sell agent runs in the Cloud app

Check resale rights and customer disclosures, then [isolate the key and set up the agent login](public/agent-key.md), test the new OpenRouter key, enter the exchange rate including purchase fees and set monthly limits here and at the provider. Use the resulting `accountHash` to prepare, review and record the `cloud` agreement for `openrouter` with products `agent` and `visibility` and uses `wallet`, `app` and `export` only where authorized.

```sh
node cf.mjs model-account --home "$INSTANCE"
# Review agreement.json against the written contract and the account above
node cf.mjs record-agreement --home "$INSTANCE" --receipt "$CONTRACT" --confirm < agreement.json
node cf.mjs open-sales --home "$INSTANCE" --channel cloud --supplier openrouter --confirm
node cf.mjs agent-start --home "$INSTANCE" --slots 2 --confirm
```

Repeat `agent-start` after updates, omitting `--slots` to keep the saved value (1–8, default 2). While other organizations wait, each gets at most half the slots rounded down, with a minimum of one.

```sh
# Stop new Cloud sales for this provider
node cf.mjs close-sales --home "$INSTANCE" --channel cloud --supplier openrouter --confirm
```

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

## Daily operator checks

Only an operator session can use these routes under `/api/v1/operator`. Keep the second factor enabled. API keys and MCP have no access. Check `GET /board` first. Treat a missing section or `complete=false` as unknown. Compare the welcome budget with daily, monthly and overall caps. Check the Connect limit at 80% and after any refusal.

Use `GET /figures?from=…&until=…` for up to 31 days. Use Unix milliseconds in UTC, including the start and excluding the end. Rows with activity appear in `daily`. Amounts are EUR cents. Revenue follows captures from paid lots. Gift-funded captures, including goodwill, stay separate. Margin subtracts supplier cost from revenue. A failed delivery with a known supplier charge contributes to lost cost. A direct account has costs and no platform revenue. Open maxima measure exposure and can include a confirmed partial cost. Wallet balance and reserved credit are current stocks and must never be added to revenue. `balanceGiftCents` is the part of `balanceCents` remaining from welcome gifts, bonuses and goodwill credit. In welcome reviews, `address` calls for an address check and `refund` for a check of the payment that earned the bonus.

Use `GET /causes?since=…` with a UTC timestamp in milliseconds from the last 31 days. It shows up to 50 groups by state and reason. Unresolved runs count even before that timestamp. Failed and stalled runs count from that timestamp. A run counts once. The combined maximum is null for a group without a price. Send the same state, timestamp and reason to `POST /runs`, using `none` for a missing reason. Start with a null cursor, then pass the last row's `startedAt`, `id` and `kind` in the cursor while `more` is true. Omitting the reason preserves the time filter for every state. The organization's `open` totals cover all queued, running and unresolved runs.

Reconcile against receipts, not allowance counters. The direct provider counter measures the installation's own allowance. Cloud keyword orders retain the supplier amount on the order. The Connect supply cap includes open exposures. A late invoice may correct a previous day's figures. Keep the sale ID when checking charges on a linked installation. Never resend an uncertain purchase. Follow the existing reconciliation instructions above. For queued work check the oldest ready job and the worker heartbeat. Runs still queued or running after one hour merit inspection.

Stop the affected channel and supplier before investigating further sales. **Stop all** (`POST /sales/stop-all` with `{"confirmed":true}`) blocks new supplier purchases through Cloud and Connect, including individual approvals without a switch. It also blocks unsent requests at the final sales check. It cannot recall requests already sent. Settlement continues. **Paid Cloud audits and wallet top-ups remain available.** The response field `closed` counts each channel and supplier combination closed by this action once, including those without a previous switch. Repeating the stop returns zero.

Check the agreement, account and usage rights before running `open-sales` on the server. Decreasing the Connect limit below current usage blocks new purchases. The first limit and increases require a fresh password check and the operator's app code when enabled. Reload after a conflict. The system journal records changes. No relay protocol change or new pairing is required.

For goodwill credit confirm the organization and reason, then reuse one request ID for all retries. The ceiling is €500 per grant. Check the organization's activity before starting a new grant.

Configure and test outbound email. The worker queues one report for the preceding UTC day, including deposits, revenue, gifts used, goodwill granted, supplier cost, margin, paid failures, failed runs and new accounts. The default is on in Cloud and off for self-hosting. `POST /daily` with `{"enabled":false}` disables future reports only. If the report is missing, check the worker, the operator address and the mail queue. The report uses local mail delivery and sends no financial details to the relay.
