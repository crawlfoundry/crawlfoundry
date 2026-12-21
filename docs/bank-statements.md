# EUR bank statements and returns

[Deutsch](de/kontoauszug.md)

The installation operator must be an active owner of the paying organization with access to every workspace. The workspace verifies membership. The organization pays across workspaces. Check each Cloud or Connect account independently on the active installation. These commands reject simulation databases. None of these commands contacts a bank, sends money or authorizes a purchase.

Verify the seller, agreement, account, original bank document, settlement date, reason, tax treatment and fees independently. Keep the originals and the exact submitted files in private operator storage. Use only a stable opaque transaction reference. Exclude names, bank account numbers, payment credentials, prompts and free text. The CLI hashes the file and each exact UTF-8 reference with SHA-256. A digest alone does not authenticate the issuer.

## Compare a statement

```sh
node dist/cf.mjs check-statement --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$STATEMENT_FILE"
```

This command uses a read-only PostgreSQL snapshot. Omit `--confirm`. The statement stays local. Use one UTF-8 JSON file up to 2 MiB with at most 5,000 settled lines and a UTC interval up to 31 days. Use plain integer EUR cents and UTC Unix milliseconds. Include `fromMs` and exclude `untilMs`. The following example starts at zero and ends at 572 cents after one fee and a partial refund.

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
  "closingCents": 572,
  "entries": [
    {
      "kind": "payment",
      "reference": "bank-incoming-001",
      "grossCents": 1190,
      "feeCents": 23,
      "bookedAtMs": 1797739200000
    },
    {
      "kind": "refund",
      "reference": "bank-refund-001",
      "grossCents": 595,
      "feeCents": 0,
      "bookedAtMs": 1797746400000
    }
  ]
}
```

Supply the same 64-character lowercase account fingerprint as the approved Connect agreement or the dedicated Cloud account. Use a separate reporting window per payer and account. Enter positive gross amounts. Payments and reinstatements increase the balance. Refunds and chargebacks decrease it. Subtract the actual fee for each line. Include only movements that fit this convention. Never invent a fee, refund or opening balance to match a total.

Exit code 0 means the supplied statement matches. Exit code 2 reports discrepancies. Exit code 1 indicates an input, access or execution error. Check `unknown_account`, `missing_local`, `missing_statement`, `duplicate_statement`, `identity`, `amount`, `ledger`, `wallet` and `closing_balance` against the originals. Inspect `openHolds` and `debtCents` separately. Internal holds and releases are absent from bank transactions. A match cannot establish completeness when a transaction is missing from both sources.

## Continue a Connect book after Cloud recovery

If only the local installation was restored, pair it again. The Cloud still holds the payer's current balance. Never submit the payment again.

On a recovered `connect-cloud` installation, first use the recovery controller to retire the original for this specific destination and compare the final books. A lost source, a manual recovery, a missing earlier approval, an older journal or a different payer, account or agreement keeps the old funds locked. Resolve pending orders, holds and disputes on the source before taking the final backup. After recovery, obtain a fresh redeemed pairing for the same payer, account and agreement. Verify the independent bank records against every original receipt.

Use the statement format above with `channel` set to `connect` and `epoch` set to the destination epoch. Add `sourceEpoch` for the immediately preceding Cloud and `agreement` for the unchanged agreement UUID. For each settled line add its `id`, original `paymentId` (identical for a payment), `netCents`, `taxCents`, `taxVersion` and `evidenceHash` (lowercase SHA-256 of that line's original supporting file). Include all payments, refunds, chargebacks and reinstatements since the first payment, even across earlier approved recoveries. End the period at or after recovery and no later than now. The 31-day limit is waived for this command. The 2 MiB and 5,000-line limits still apply. If the full book does not fit, leave it locked.

```sh
node dist/cf.mjs continue-connect-book --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$NEW_CLOUD_GRANT" --receipt "$COMPLETE_STATEMENT" --confirm
```

`continued` records the approval without changing a posting or granting purchase rights. If the response is lost, repeat the exact file and grant to obtain `same`. Verify supplier permissions separately. For later returns use the new epoch and the original `paymentId`. A copy of the database alone cannot establish that all other copies are offline.

## Authorize dedicated Cloud funding

Only a dedicated installation provisioned as `cloud` can accept approved company payments into its existing EUR book. Self-hosting and both Connect roles are excluded. This procedure grants no supplier licence, gift, subscription or role. Obtain independent approval for the specific business agreement, seller obligations and tax treatment before the first payment.

Use the statement's organization, workspace, epoch, accountHash, mode, currency and channel (`cloud`) in a private JSON approval. Add a new UUID `id`, the server tariff UUID `accountId`, positive integer `priceVersion`, `taxVersion`, UTC expiry `expiresAtMs`, and three distinct lowercase SHA-256 digests of the reviewed documents in `agreementHash`, `legalHash` and `taxHash`. The payer fingerprint and tariff UUID are separate identifiers. Keep the approval ID as `GRANT_ID`.

```sh
node dist/cf.mjs approve-cloud-funding --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$APPROVAL_FILE" --confirm
node dist/cf.mjs credit-cloud-payment --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --receipt "$PAYMENT_FILE" --confirm
```

Run the second command separately for each settled `payment` below, after checking the bank statement. Only a new receipt booked after approval can credit net cents. Do not first log it with `record-payment`. Prior journal entries, opening balances, gifts and simulation funds cannot be converted. Use the same original document to resolve an interrupted reply. Check the statement again. Record corrections through `record-payment` even after revocation. A hold or unpaid debt blocks new reservations. Revoke the approval to stop new spending and funding. Already reserved amounts remain tied to the original purchase.

```sh
node dist/cf.mjs revoke-cloud-funding --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --confirm
```

## Record one verified document

```sh
node dist/cf.mjs record-payment --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$DOCUMENT_FILE" --confirm
```

This writes an immutable journal entry. For a live Connect payment, follow [Connect funding](connect.md#approval-and-funding). The verified original is mirrored automatically. A Cloud `payment` through `record-payment` stays journal-only. The example below records a confirmed voluntary refund of €5.95 against an €11.90 payment and a prior hold.

```json
{
  "organization": "10000000-0000-4000-8000-000000000001",
  "workspace": "10000000-0000-4000-8000-000000000002",
  "epoch": "10000000-0000-4000-8000-000000000003",
  "channel": "connect",
  "accountHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mode": "live",
  "currency": "EUR",
  "kind": "refund",
  "reference": "bank-refund-001",
  "grossCents": 595,
  "feeCents": 0,
  "bookedAtMs": 1797746400000,
  "id": "10000000-0000-4000-8000-000000000004",
  "paymentId": "10000000-0000-4000-8000-000000000005",
  "linked": "10000000-0000-4000-8000-000000000006",
  "basis": "voluntary",
  "netCents": 500,
  "taxCents": 95,
  "taxVersion": "manual-1",
  "cumulativeGrossCents": 595
}
```

Choose a new UUID for each document. Keep `paymentId` and `taxVersion` from the original. Use `linked: null` when no prior hold or loss applies. After an interrupted reply repeat exactly the same file. `same` indicates a previously recorded entry. Do not retry conflicting evidence with a new ID.

| Document     | Required evidence                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment`    | Cloud only. Use `basis: "payment"`, identical `id` and `paymentId`, and the verified gross, net, tax and fee.                                                                                      |
| `hold`       | Document the requested voluntary refund or disputed amount before a return. Use `voluntary` or `dispute`, a unique case reference and zero fee. A funded account locks the available paid portion. |
| `release`    | A cancelled refund or resolved dispute releases only the referenced hold. Use its basis and amounts, zero fee and the hold UUID as `linked`.                                                       |
| `refund`     | A voluntary refund requires the matching hold. Use `mandatory` only for documented compulsory returns.                                                                                             |
| `chargeback` | Use `dispute` for a confirmed loss and link any open hold. Record actual dispute fees separately in `feeCents`.                                                                                    |
| `reinstate`  | Use `dispute` and the exact original chargeback UUID as `linked` for a fully reversed loss. This cannot reinstate a previous refund.                                                               |

For refunds and chargebacks include `cumulativeGrossCents` after this movement, net of reinstatements. Document only the new difference. A repeated cumulative amount is no new debit. The original net-to-gross ratio applied to the cumulative amount determines the rounded net correction. Taxes are the remainder. For a compulsory reversal in either funded channel exceeding the available paid balance, debt blocks new spending. An existing order can finish and its unused reservation pays down debt first. Stop and investigate any unsupported split, ambiguous reference or inconsistent balance. Never use these commands to simulate a bank action.
