# Approve a supplier use

[Deutsch](de/lieferantenfreigabe.md)

The local installation operator records a prior written approval. Verify the supplier, account and covered use independently. Keep the original and a representative example with the input, transformation, visible fields, price, export, retention and recipient in the operator's private records. The command checks the scope and hashes the supplied file. It cannot determine whether a document is authentic or whether the agreement covers this use.

Use the installed CLI on the operator host. Keep both inputs outside the installation and its release package. The evidence must be one regular file of up to 16 MiB. The CLI passes only its SHA-256 digest and the fields below to the migration role.

```sh
node cf.mjs approve-supplier --home "$HOME_DIR" --receipt "$APPROVAL" --confirm < scope.json
node cf.mjs revoke-supplier --home "$HOME_DIR" --grant "$APPROVAL_ID" --confirm
```

The first command returns the approval ID and expiry. Save the ID for withdrawal. The second command revokes that approval. A repeated withdrawal returns `revoked: false`. There is no automatic renewal.

Use a flat JSON object for `scope.json`. All fields are required.

| Field                           | Value                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `epoch`, `mode`                 | Installation UUID and its current service mode                                                                                                                                                              |
| `organizationId`, `workspaceId` | Source organization and workspace UUIDs. For a cloud Connect sale use its payer and a null workspace.                                                                                                       |
| `supplier`, `accountHash`       | `dataforseo` and the lowercase 64-character account scope digest bound to the purchase. Use the original order's `scope_key` for market and keyword orders. Connect uses the grant's approved login digest. |
| `product`                       | Exact purchase product, for example `domainSnapshot`, `marketLinks`, `keywordMetrics` or `organic`                                                                                                          |
| `channel`, `recipient`          | One channel and one recipient UUID, as described below                                                                                                                                                      |
| `reference`                     | Opaque UUID of the written agreement, matching the grant agreement for Connect                                                                                                                              |
| `expiresAt`                     | Future UTC Unix time in milliseconds, at most 24 hours after approval                                                                                                                                       |

Bind `api` and `mcp` to the actual reader grant, `report` and `export` to the intended customer, `reuse` to the target workspace and `app` to the original workspace. The ordinary cloud wallet recipient is the paying organization. For Connect, approve both `connect` and `wallet` separately for the paired installation and `keywordMetrics`. The two approvals must cover the same agreement and supplier account.

Approval never creates a login, reader grant or spending authority. Access still depends on the original evidence and the reader's permissions. Expiry, revocation or a new installation epoch blocks subsequent licensed access. Prior financial receipts remain available for reconciliation. Revocation cannot recall copies already delivered.
