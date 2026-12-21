# Connect for keyword metrics

[Deutsch](de/connect.md) · [Disposable simulator](connect-test.md)

Connect is off by default. It supports manually confirmed national keyword metrics for explicitly authorized local organizations and a designated Cloud payer per profile. Rankings, model calls, shared caches, resale and automatic top-ups are outside this scope. The service requires maintainer review of the protocol, permissions, migrations and ledger before release. Obtain written authorization covering the supplier account, wallet billing, data delivery and storage before enabling it. An agreement ID records an operator's authorization. The software cannot establish legal coverage.

## Installation

The local application and its market worker (`CF_TASK=market`) use the same local mount. The hosted relay runs in the Cloud application with its own mount. Leave `CF_MARKET_MODE` and `CF_MARKET_SUPPLIER` unset for these processes. Both servers reject stored and new direct market credentials. Use separate supplier accounts for hosted Cloud work and Connect. No supplier credential belongs on the local installation. See [Installation](connect-deployment.md) for deployment and rotation.

Set `CF_CONNECT_PROFILE` to the UUID of that installation's server-managed JSON file at `/run/secrets/connect`. Restrict it to the process owner. Keep private keys outside database backups. Use the following fields.

| Field                                         | Meaning                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `origin`, `epoch`                       | Profile UUID, exact public HTTPS origin and current installation epoch UUID. A change to the local profile, tenant, key or price card requires a new grant.                                                                                                                                             |
| `privateKey`                                  | Unique Ed25519 key for this side, PKCS#8 DER encoded as unpadded base64url.                                                                                                                                                                                                                             |
| `payer`, `agreement`                          | Both sides use the same Cloud organization UUID and agreement object. Its fields are `reference` (UUID of verified written approval), `channel` (`connect-wallet-keyword-metrics`) and `validUntil` (UTC Unix milliseconds).                                                                            |
| `priceVersion`, `eurPerUsd`, `riskLimitCents` | Identical version ≥ 2, exact decimal exchange rate as a string and rolling supplier exposure cap of 1–500 EUR cents. The product catalog supplies the request and result rates.                                                                                                                         |
| Local only                                    | `side` is `local`. Provide `organizationId`, `relayOrigin` and the pinned relay public key `relayKey` in SPKI DER as unpadded base64url.                                                                                                                                                                |
| Relay only                                    | `side` is `cloud`. `account` holds the dedicated `login` and `password`. `approvedLoginHash` and `cloudLoginHash` are distinct lowercase hexadecimal SHA-256 digests of the lowercase approved Connect login and the separate hosted Cloud login. Verify both against the operator's account inventory. |

## Approval and funding

The owner commands at `POST /api/v1/organizations/:organizationId/connect` require a session, matching session and access headers and the same origin. The local installation operator must own the local organization. Use `begin` and pass the challenge to the designated Cloud owner. Add a `dailyLimit` of 1–500 EUR cents to the returned terms. The Cloud owner sends `approve` and the local owner sends `activate` with identical terms and `confirmed` set to true within five minutes. Approval lasts up to 24 hours and ends on revocation, expired coverage or a lost owner role. Renew or rotate with a new local profile ID and key after revoking the old grant. A restored installation needs new approval and separate financial reconciliation.

The database binds each challenge to the operator, membership, organization, key, installation and agreement. Within the original five minutes, `begin` returns the same pending challenge even after a restart. If a redemption response is lost, repeat `activate` with the exact terms already approved. The original redemption stands. For an expired, unredeemed challenge, repeat `begin` and obtain approval again. If the Cloud redeemed it and local activation is still missing after expiry, revoke it on the Cloud and start with a new local profile ID and key.

The two databases must be bound to `connect-local` and `connect-cloud`. Before the first purchase, the Cloud operator needs two documented approvals for `keywordMetrics`. Use `approve-supplier` separately for the `connect` and `wallet` channels. Both must match the Cloud epoch, payer, approved Connect account and agreement reference. Set `workspaceId` to null and `recipient` to the installation ID in the pairing. Missing approval blocks new orders. After revocation the Cloud returns only the receipt on a status request.

Only the trusted database operator (`cf_migrate`) can record an independently reconciled bank transfer with `billing.connect_credit`. There is no live checkout or automated bank verification. Require a dedicated payer with an empty wallet or exclusively matching, attested Connect payments. Keep the original bank statement, tax calculation, payment UUID and evidence in the operator's secure records.

After local recovery, pair again to use the current cloud balance. After cloud recovery the operator may [continue the same ledger](bank-statements.md) only after retiring the original for this specific destination, reconciling the complete statement and verifying the same payer, account and agreement. Unverified balances stay blocked. Test credit is excluded. See the [decision and limits](adr/0015-connect-recovery.md).

The positional parameters are the payer UUID, Cloud epoch, redeemed grant ID, agreement UUID, unique payment UUID, SHA-256 of the stable bank reference, SHA-256 of the supporting evidence, currency `EUR`, net cents, gross cents, tax cents, payment fee cents, tax version and settlement timestamp in UTC Unix milliseconds. Use bound parameters. Only funds received after redemption are accepted. Repeat an identical entry with the original IDs after a lost response. A different amount, duplicate reference or conflicting evidence stops the transaction. Check the immutable paid event and transfer from `source` to `available` against the bank record before permitting purchases.

## Inspect the pairing and spending limits

An owner can send `{"action":"overview"}` to the same organization route. This reads the installation’s own state without contacting the Cloud or the supplier, starting a pairing or reserving funds. On the Cloud side, pass `id` to select an existing pairing approved by the signed-in payer. Without a selection, `unselected` means no individual pairing has been checked.

Before approval, both owners must review the target installation, national keyword metrics, price version and daily limit in the transferred terms. Crawl Foundry Cloud receives the phrases, language, country, technical pairing and operation data, price version and maximum amount. DataForSEO receives the phrases, language, country and a separate technical task identifier. The Cloud clears result data after 24 hours and retains financial records. The operator must check and disclose the supplier’s retention periods, other subprocessors and required agreements in advance. The `disclosure` fields describe the technical data flow and do not establish legal clearance.

Locally, `localDailyLimitCents` and `localRemainingCents` show the organization’s UTC daily limit and remaining allowance after existing commitments. `cloudDailyLimitCents` is the shared ceiling. Additional organizations see only their own allocation. `steps` lists the available management actions and `blockedBy` indicates a known restriction. Every purchase still requires fresh checks of remote permissions, costs and limits even when the pairing is `active`.

Only the installation operator who owns the original organization can request a Cloud balance check with `{"action":"overview","refreshBalance":true}`. Never prefetch this request. Otherwise `cloudBalance` remains null. A signed answer supplies `checkedAt` in UTC Unix milliseconds and `availableCents` in EUR cents. A `null` amount indicates pending reconciliation. Only the number `0` confirms zero available cents. If a check fails, never present an earlier value as current.

## Stored keyword metrics

Before displaying Connect metrics, the installation requests the current rights for its pairing via `keyword-access`. The relay signs the reply for that request. The check sends no search terms, measurements, prices or workspace IDs. Revoking delivery in the Cloud blocks stored metrics and their reuse at the next check, even if the local allocation remains active. Local data, imports and accounting receipts remain available.

Network outages normally block display of Connect metrics. If written terms explicitly cover offline display, the Cloud operator can record an additional [supplier approval](supplier-contract.md). Use the same scope as for delivery with `channel: connect`, `product: keywordMetrics.app.offline` and the explicitly authorized end time in `expiresAt`. Omit this approval if the agreement gives no deadline.

After a successful check, offline display ends at the earliest expiry of the pairing, agreement, delivery, wallet or offline approval. During an outage the installation can detect new Cloud revocations only when communication resumes. Denial, a bad signature or a restart clears the in-memory permission. Offline access permits neither new purchases nor reuse for quotes. Display rights grant no export or third-party access.

## Local organizations and spending limits

The pairing initially authorizes the organization in `organizationId`. Its local daily limit initially equals the approved Cloud limit. Only the installation operator who paired this profile can authorize additional organizations. The operator must own each target organization. Loss of that role disables the allocation. Only the original organization can request the Cloud balance.

For each additional organization, use `POST /api/v1/organizations/:organizationId/connect` with the target organization ID in the path and its current access revision. The JSON `id` is the active pairing ID. The example `dailyLimit` is 50 EUR cents per UTC day.

```json
{ "action": "allocate", "id": "<pairing-uuid>", "dailyLimit": 50, "confirmed": true }
```

The same command can narrow the original organization's local limit. Each organization can receive one explicit allocation per pairing from 1 cent up to the Cloud limit. Repeating the same command has no further effect. An owner of the target organization can revoke its allocation with `unassign`, the same ID and `confirmed` set to true. Omit `dailyLimit` for revocation. A revoked allocation or a different limit requires a new pairing. Existing charges and open holds still count toward the local limit. Dispatched orders retain receipt recovery after revocation while data delivery stops.

The Cloud checks its shared daily cap and payer balance independently. Local organizations receive no credit or access to other organizations' receipts. Allocation does not bill local customers.

## Receipts and recovery

Use the [EUR statement and returns procedure](bank-statements.md) to check a settled bank transfer or record a verified refund or chargeback. Each channel has its own statement.

The signed relay at `POST /api/v1/connect` checks the authorization, tariff, account, budget and payer separately. The Cloud reserves the confirmed maximum once, charges for complete units with the 40% Connect markup and returns unused cents to their original grants. A local budget records usage without a local wallet withdrawal. The owner's `balance` action returns the Connect amount available to this grant.

If a response is lost, keep the same mounted identity and resume the worker. It requests signed status by operation ID. Compare `billing.connect_receipt` locally with `billing.connect_sale` and the Cloud ledger by sale ID. A lost supplier response permits only an invoice lookup. An invoice alone records operator cost without charging the customer. Unknown dispatches require operator review. Never repeat the paid request to investigate a missing receipt. After 24 hours the relay removes retained measurements and releases abandoned holds. Revocation suppresses further data delivery while retaining financial evidence.

Before dispatch the relay records the supplier tag, a digest of request metadata and the price schedule. After an interruption it looks for one unambiguous supplier invoice by tag after at least 90 seconds. It waits at least five minutes between further lookups. Recovery requires the same Cloud epoch, payer, agreement, supplier account and tariff version. Unresolved dispatches continue to count against that account’s risk limit. The local receipt lists the supplier task, delivered units, USD cost and charged EUR cents separately.

Run the isolated tests with `node --test --test-concurrency=1 tests/contracts/connect-restart.test.ts tests/contracts/connect-live.test.ts tests/contracts/connect.test.ts`. The recovery test uses two disposable PostgreSQL clusters, real sessions and loopback HTTP servers. It follows the purchase through a worker crash to the result read back from the app API. Bank evidence, the supplier and TLS termination are simulated.
