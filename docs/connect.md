# Connect protocol

[The guide for operators](public/connect.md) covers connecting, limits and switching. [Operate a Cloud installation](cloud-operator.md#sell-to-connected-installations) covers the relay. This page holds the rules behind both.

## Parts

| Part                               | Task                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Installation                       | Starts every call. Keeps its private key sealed with the installation key. Applies its own limits first.           |
| Relay (`connect.crawlfoundry.com`) | Verifies signatures, reserves the balance, buys at the supplier and hands the answer over. No website, no session. |
| Cloud                              | An owner confirms a connection, sees its use, changes limits and disconnects.                                      |

A connection is a row in `billing.connect_grant` with `term = 2` on each side. It belongs to the paying organization, not to the person who confirmed it, and it has no expiry date. It ends when one side disconnects.

## Connecting

The installation creates an Ed25519 key and sends a request to `POST /v1/pair`. An owner confirms it at `/connect/<id>` within 15 minutes. The installation collects the decision with a secret it kept since the start and with its key, so the address alone gives nobody access. A code for new installations replaces the confirmation. It lasts one hour, works once and only its hash is stored.

Every call to `POST /v1/link` is a signed envelope with a nonce, the time and the epoch of the installation. Replies are signed with the key that the product pins. Without a valid signature nothing counts, not even a refusal. The installation renews its key every 30 days. A clock that is off is corrected once with the signed time of the relay.

A restored installation reports a new epoch and buys again only after its operator confirmed that no other copy runs. Two active copies stop all purchases.

## Buying

Connect is a source of the installation account, not a second way to buy. Quotes, approvals, limits, orders and workers are the same as with an own supplier account. The adapters receive another `Transport`.

AI answers use one order for each run, supplier and price version. The database stores the order and the part number of every answer in `billing.connect_visibility` and `billing.connect_answer` before anything is sent. A missing answer is only looked up with `fetch`, so it is never bought twice. After a price change the run continues with a new order. `billing.connect_orders_due` closes an order once its run has ended and no answer is open, at the latest after 30 hours.

1. `open` reserves the confirmed maximum in the paying balance. The same operation ID and content never reserve twice.
2. `send` stores the request before the relay calls the supplier. A repeated `send` never buys again. It returns the stored state.
3. `fetch` and `read` return the answer. A lost reply can be read again.
4. `close` settles the actual cost with the margin, rounded up once to the cent and at most the confirmed maximum. The answer is deleted and the rest released.

If the outcome at the supplier stays unknown, the relay looks for the task in the supplier's list and never sends it again. The order is settled after 24 hours at the latest. An answer nobody collects is deleted after seven days.

The relay checks the operator's monthly purchase limit before it reserves. The status of a link names what can still be sold (`sellableCents`) when that is tighter than the balance and the limit of the link, so the installation offers no purchase beyond it. If another buyer was faster, `open` refuses, the order ends as `declined` and the local reservation is released. The former profile gets a signed receipt `denied` over zero cents instead and learns of the limit only then.

Changing the source does not touch orders under way. They finish with the source they started with.

## Rights to purchased data

The relay signs what the supplier agreement allows for each product and the installation stores it. For a purchase, the latest version in effect at that time counts. A better agreement also covers earlier purchases, a restriction never takes anything away. While connected, purchased data is visible. After a disconnection it stays visible if the agreement allows `app`.

On which ways data may leave the installation is a statement of its own. The call `uses` returns for each product the ways `api`, `mcp`, `report`, `export` and `reuse` that the agreement covers and the day it ends. Every statement is signed for one link. It is a call of its own because neither side accepts a field it does not know. A relay from before answers 400, an installation from before never asks.

- A way counts only if the agreement covers it for the account that sells now and for every account this link has bought from. One statement therefore covers earlier purchases too.
- The installation asks together with the status. It stores a statement in `billing.connect_use` when it has changed. The rows stay as they are, with their signature and the time they arrived, so it can be shown what applied to a purchase.
- The newest statement counts for buying and for reading, up to the end it names. This differs from `app` above: if the agreement no longer names a way, it closes for all data, as in a Cloud and with an own agreement.
- Without a statement nothing leaves, and programs get `not_shared`. An empty statement means the same.
- After a disconnection the last statement applies, at most until the end it names.

The check is `billing.connect_covers`, called by `billing.supplier_permitted` like the own agreement of an installation. The product of a purchase, its account and its way decide, never the request of a program.

## Test relay

`CF_CONNECT_RELAY`, `CF_CONNECT_RELAY_KEYS` and `CF_CONNECT_CLOUD` replace the address, the pinned keys and the Cloud together. Use them only with a relay of your own for tests.

## Former profile for keyword metrics

This former mode lets a self-hosted installation buy national keyword metrics through a Cloud installation that pays the supplier. It is off by default and not generally available. Rankings, resale, shared caches and automatic top-ups are out of scope. Agent runs exist only in a test profile. Before a real start, a maintainer reviews protocol, permissions, migrations and ledger, and written approval must cover the supplier account, billing, delivery and storage. An agreement ID records an authorization. It does not prove one.

### Set up both sides

Each side has its own HTTPS origin on port 443 with a full domain name, its own epoch and its own database. From the local side the relay must resolve to public addresses. Clocks may differ by 30 seconds at most.

**The first selection is permanent.** `--confirm` binds the database to `connect-local` or `connect-cloud`. You cannot switch sides. Only the local side can [leave the profile](#leave-the-former-profile). Do not use `--cloud`, which is reserved for a [dedicated Cloud installation](cloud-operator.md).

1. Finish or reconcile open orders. Stop a running agent. Remove stored market credentials on both sides and omit `external`, `google` and `marketSupplier` from the selection.
2. Store the profile of each side as `DIR/connect.json` with mode 0600. Keep private keys out of database backups. Only the relay receives the dedicated supplier account.
3. Apply a selection such as `{"connect":{"side":"local","id":"PROFILE-UUID","organizationId":"ORGANIZATION-UUID"}}` on each side. On the relay `side` is `cloud` and the organization is the profile's `payer`.

```sh
node cf.mjs providers --home DIR --confirm < SELECTION.json
node cf.mjs status --home DIR
```

| Profile field                                 | Meaning                                                                                                                                                              |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `origin`, `epoch`                       | Profile UUID, public HTTPS origin and current installation epoch. Any change needs a new grant.                                                                      |
| `privateKey`                                  | Own Ed25519 key of this side, PKCS#8 DER as unpadded base64url                                                                                                       |
| `payer`, `agreement`                          | Identical on both sides. `agreement` holds `reference`, `channel` (`connect-wallet-keyword-metrics`) and `validUntil`.                                               |
| `priceVersion`, `eurPerUsd`, `riskLimitCents` | Identical version of at least 2, decimal exchange rate and rolling supplier exposure of 1 to 500 cents                                                               |
| Local only                                    | `side: "local"`, `organizationId`, `relayOrigin` and the pinned public `relayKey` in SPKI DER                                                                        |
| Relay only                                    | `side: "cloud"`, `account` with `login` and `password`, and the distinct digests `approvedLoginHash` and `cloudLoginHash`. Check both against the account inventory. |

The installer mounts a copy at `/run/secrets/connect` and sets `CF_CONNECT_PROFILE`. After an interruption run `start` with the same installer. Never edit `provider-change.json`, `.env` or `instance.json` by hand.

### Pair and fund

Owners use `POST /api/v1/organizations/:organizationId/connect` with a session. The local side sends `begin`. The Cloud owner reviews the returned terms and sends `approve` with a `dailyLimit` of 1 to 500 cents. The local owner sends `activate` with identical terms and `confirmed: true` within five minutes. If the reply to `activate` is lost, repeat it with the same terms. A grant lasts up to 24 hours and ends with revocation, expired coverage or a lost owner role.

The relay needs two `approve-supplier` entries for `keywordMetrics`, one for `connect` and one for `wallet`, with `workspaceId` null and the installation ID as `recipient`. Only verified payments count. Any other balance of the payer stays unused and blocks nothing else. [Credit a verified transfer](cloud-operator.md#accept-payments) there.

- `overview` reads the own state without contacting the other side. `"refreshBalance":true` asks the relay for the balance and is allowed only to the local operator of the original organization. `null` means open reconciliation. Only `0` confirms an empty balance.
- `allocate` lets the operator share the pairing with another organization they own, with its own daily limit. `unassign` revokes it. The Cloud limit always applies across all of them.
- Before approval both owners must see the target installation, the daily limit and what is transferred: phrases, language, country and technical identifiers. The relay deletes results after 24 hours and keeps financial records.

### Purchase, outage and recovery

The relay reserves the confirmed maximum once, charges completed units with the 40% markup and releases the rest. The local budget records the usage without a wallet entry. If a response is lost, the worker asks for the status by operation ID. **Never repeat the paid request to look for a receipt.** Unresolved dispatches count against the supplier limit until an operator reviews them.

Before stored metrics are shown, the installation asks the relay for the current rights. A revocation or a normal outage blocks the display. Offline display needs a separate supplier approval for `keywordMetrics.app.offline`. It never allows a purchase or an export.

If an invoice arrives late, match it on the relay. The file format is the one of [`reconcile-cloud`](cloud-operator.md#reconcile-an-invoice-after-recovery) with `agreement` and `accountHash` instead of `order` and `accountId`. Results stay deleted and the payer is not charged.

```sh
node cf.mjs reconcile-connect --home DIR --email OPERATOR --organization ID --workspace ID --grant GRANT --receipt FILE --confirm
```

To disconnect, stop new orders, revoke the grant on both sides and run `providers --home DIR --disable`. With `cloudConfirmed: false` only the local side is revoked, so repeat `revoke` once the relay answers. A restored installation starts disconnected on the same side and needs a new profile, a new pairing and [reconciled payments](cloud-operator.md#continue-a-connect-book-after-recovery).

### Leave the former profile

A buying installation moves to a lasting link in four steps. The relay side needs no change, it can sell over links as it is.

1. Finish or reconcile open orders, stop a running agent and revoke the pairing on both sides.
2. Remove the profile with `node cf.mjs providers --home DIR --disable`.
3. Run `node cf.mjs release-connect --home DIR --confirm`. The database becomes a normal self-host again and remaining expired pairings are closed. Repeat the command after an interruption.
4. Connect under **Settings → Operator → Providers → Connect** or enter an own supplier account.

There is no way back to the former profile. Receipts stay. Metrics bought with it need the live rights of the former pairing, so they are no longer shown, as after any disconnection of that profile. Schedules need a new confirmation because payer and price change.

### Test

`node --test --test-concurrency=1 tests/contracts/connect.test.ts tests/contracts/connect-restart.test.ts tests/contracts/connect-live.test.ts tests/db/connect-late.test.ts` runs both sides on loopback with a simulated supplier. `tests/contracts/connect-agents.test.ts` covers agent runs.
