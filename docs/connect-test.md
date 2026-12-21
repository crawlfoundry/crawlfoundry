# Try Connect on two local installations

[Deutsch](de/connect-test.md) · [Separately approved Connect service](connect.md)

The test runs two independent application servers and two temporary PostgreSQL clusters on loopback. A local simulator supplies keyword metrics. All balances, prices and receipts are fictional. The run makes no external purchase and deletes both databases on completion.

From a checkout with the dependencies installed, run

```sh
node --test --test-concurrency=1 tests/contracts/connect.test.ts
```

The test explicitly enables a separate profile on each server. Ordinary installations have no Connect endpoints by default. The single-server demo leaves them disabled. This profile covers one local organization and one selected cloud payer. It does not expose a production service, an interface for resale, model calls, scheduled rankings or a browser setup screen.

## What happens

1. The local operator signs in as an owner. The application issues a pairing challenge with the installation ID, key fingerprint, keyword metrics capability and price version. An owner of the selected cloud organization confirms that scope and a daily spending limit. The installation signs the one-time exchange within five minutes. The test approval lasts one day. If the first response is lost, the same operator can retry activation for the same organization with unchanged consent within the original five minutes. The cloud confirms the existing redemption. Recovery requires the same running test profile because a restart discards the installation key.
2. The operator rotates the key. Private keys stay in memory. A fresh process, clone or restored installation needs new approval. Either side can revoke access. If the relay is offline, a local revocation takes effect immediately and reports whether the cloud confirmed it.
3. The normal keyword flow checks workspace access and presents a maximum price. Approval reserves local budgets. The worker sends only the terms, market, language, operation ID and approved price information over a signed loopback request. The relay checks its own authorization, daily limit and available balance. One synthetic batch costs 10 cents before the 40% Connect markup. Only the cloud payer reserves and pays 14 cents.
4. The test disconnects after payment. A replacement worker retrieves the same receipt and measurements by operation ID. A duplicate cannot purchase again. Changing an approved payload is rejected. The local organization records usage against its budget without an EUR ledger entry. A current, authorized result is free to reuse.
5. The second test revokes approval while the queue is waiting for results. The cloud releases reserved funds and withholds the data. A failed transfer never switches automatically to a different source.
6. The third test moves the dispatch timestamp back by 24 hours. Repeated cleanup releases the hold just once. The late result and a replay both return the unresolved receipt without buying again.

The operator commands use the application's session and organization access checks at `POST /api/v1/organizations/:organizationId/connect`. The private relay accepts signed test messages only. The local balance and the confirmed cloud balance remain separate. Completed results stay available locally within the authorized profile during an outage. The relay drops the result on revocation and cleans up old results after 24 hours. An unresolved dispatch releases its reservation after that window and remains blocked for review. Financial receipts remain separate from result data until the test databases are destroyed.
