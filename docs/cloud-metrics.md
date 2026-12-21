# Check keyword metrics in the Cloud laboratory

[Deutsch](de/cloud-metrics.md)

This laboratory checks a standalone Cloud installation for national keyword metrics using synthetic accounts. It cannot enable a purchase, post a payment or modify an existing installation.

## Run locally

Run this command from the source directory with the project dependencies and local PostgreSQL test binaries available.

```sh
node tools/cloud-metrics-lab.ts rehearse --compose
```

The command creates a dedicated installation epoch and a short-lived profile. It starts local PostgreSQL, migrates an empty database in `cloud` mode and starts the app, authentication and market worker in the test process. The app must return HTTP 204 at `/health`. The worker registers the keyword queue. Its test transport refuses every external call. The rehearsal compares the rate card's account scope with PostgreSQL and checks that no grants, credits or orders exist. It then stops the services and removes the temporary files.

With `--compose`, Docker Compose also checks the merged configuration of `deploy/templates/compose.yaml` and `deploy/templates/cloud-metrics-lab.yaml` offline. This check requires the Compose plugin. It starts no containers and pulls no images. Every network is internal and no port is published. Omit the flag if the plugin is unavailable. The result then shows `skipped` for `compose`. A successful run reports `ready` for the app and market worker, zero provider calls and zero purchases.

## Check two private files

Use only synthetic laboratory data for a separate preflight. Create a private directory outside the source tree. On Unix, set the directory mode to 0700 and both regular files to 0600. On Windows, restrict access to the operator account. Keep links, additional files and alternative provider profiles out of this directory.

| File             | Contents and recipient                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloud-card`     | Only the rate card JSON object. The app receives it at `/run/secrets/cloud-card`.                                                                                               |
| `cloud-supplier` | A JSON object with the identical card in `card` and an `account` containing `login` and `password`. Only the market worker receives this file at `/run/secrets/cloud-supplier`. |

The card contains the exact HTTPS `origin` without a path or port, installation UUID `epoch`, tariff `priceVersion` of at least 2, future `validUntil` in UTC milliseconds, positive decimal `eurPerUsd` as a string and `riskLimitCents` in whole cents. For `approvedLoginHash` and `connectLoginHash`, encode each lowercased login as UTF-8 and use its SHA-256 digest in lowercase hexadecimal. Cloud and Connect must have distinct logins. Keep endpoints and supplier prices out of both files.

Obtain `CF_ORIGIN` and `CF_EPOCH` independently from the intended laboratory installation. Only the app and market worker also use `CF_MARKET_MODE=cloud`. All application services require `CF_SERVICE_MODE=cloud`.

```sh
CF_SERVICE_MODE=cloud CF_MARKET_MODE=cloud CF_ORIGIN="$ORIGIN" CF_EPOCH="$EPOCH" \
  node tools/cloud-metrics-lab.ts check "$PRIVATE_DIR"
```

This preflight only reads the two files and local configuration. It returns `accountId`, `priceVersion`, `validUntil` and `accountHash`. On failure, review the installation, file permissions and both cards. Keep real credentials out of the laboratory.

## What remains blocked

Starting the laboratory grants no licence. A separate operational path requires two independent [supplier approvals](supplier-contract.md) for the same organization, workspace, epoch and `keywordMetrics` product. The recipient for `wallet` is the organization. The recipient for `app` is the workspace. Both approvals use the preflight's `accountHash`, calculated by `rateScope(rates)`. Keep the login digest and payer fingerprint separate.

[Approving and recording payment](bank-statements.md) additionally requires `approve-cloud-funding` and `credit-cloud-payment` with the matching tariff `accountId` and version. Keep those actions outside the laboratory. A technical check cannot establish contractual rights, available credit, a live supplier response or permission to distribute results through other channels.
