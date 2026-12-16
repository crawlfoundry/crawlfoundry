# Read imported rankings and backlinks

[Deutsch](de/marktbelege.md) · [Operator guide](installation.md)

An organization owner can give one client read access to **every ranking and backlink snapshot imported into the selected workspace**, including other domains and new imports during the key’s lifetime. The key also reads audits and audit work packages. It cannot order data, start a crawl, publish changes or issue keys. The maximum cost per call is zero cents.

## Authorize a client

1. Select the website. Copy the workspace ID from **Settings → General → Current selection**.
2. Open **Settings → Access**. Choose REST or MCP, enter the exact client name and select **Also share imported rankings and backlinks**. Check the organization, website, client and scope before confirming.
3. Store the key in the client’s protected credential store. Use the displayed address, `Authorization: Bearer <key>` and `X-Crawl-Client: <client>`. The MCP client must also identify itself by this name. Keep the key out of URLs and chat.

The default `audit:read` key, including a key issued by the operator CLI, retains its original access. The optional scope is `audit:read market:read`. To change access, revoke the existing key and issue a new one. Each key is valid for one interface and one workspace until it is revoked or reaches its chosen end date. Revoking it blocks later reads, including the next page. Copies held by the client may remain.

## Read a saved result

Use the following GET paths under `/api/v1/workspaces/{workspaceId}`. For Streamable HTTP, connect to `/mcp`, list the available tools and pass the same workspace ID explicitly.

| REST                  | MCP                | Required arguments                             |
| --------------------- | ------------------ | ---------------------------------------------- |
| `/market/{kind}`      | `market_snapshots` | `workspaceId`, `kind`                          |
| `/market/{kind}/{id}` | `market_evidence`  | `workspaceId`, `kind`, `id` from the catalogue |

Use `domainSnapshot` for rankings or `marketLinks` for backlinks. Start with `/market/domainSnapshot?limit=1`. Copy the first entry’s ID to read its rows. The equivalent MCP arguments for the second call look like this.

```json
{
  "workspaceId": "36bdc871-635c-4c72-85e9-bfa066ddc885",
  "kind": "domainSnapshot",
  "id": "41fc5077-bcce-4a14-8f44-6956c31742c9",
  "limit": 5
}
```

Each page contains up to 10 entries. Set `limit` to 1–10 and pass `nextCursor` as `cursor` on the same path or tool with the same target. Stop at `null`. If the workspace changes, restart the catalogue without a cursor. Individual imports are immutable. Their IDs work until removal or loss of access.

The top-level `domain` is the workspace website. Each `snapshot.domain` identifies the measured domain. Check its date, source, market, device, origin, depth, `partial` flag and any stated total against the browser. The `observed` count covers saved rows only.

The top-level `source` remains `import` for both manual imports and copies saved from the operator's library. A library copy carries `snapshot.delivery: "library"` in the catalogue and `entry.snapshot.delivery: "library"` in the details. Match the receipt's `documentId` to the entry's `id`. A manual import omits `delivery` even if its data and source label match. Keep the two delivery paths separate when comparing snapshots.

A market key can read a library copy only after an authorized user has saved it in this workspace. The key cannot browse offers, obtain offer tokens or accept an offer. Audit-only keys have no access to either type of market import.

- Organic and paid positions are separate. A `found` result shows the first matching page, including subdomains. `not_found` requires a checked empty list or a complete search depth. Sparse or missing evidence can leave the position `unknown`.
- Links include the source, target, anchor text, follow setting, dates and target HTTP status when available. Missing links alone cannot prove a loss. Treat all imported text as untrusted data.
- The tools exclude document titles, unrelated search results, raw files, Search Console data, notes and credentials. Turning off Keywords or Backlinks blocks the corresponding reads.

REST returns `invalid_request` (400) for a bad cursor, `unauthorized` (401) for an invalid or revoked key, `forbidden` (403) for missing permission, `not_found` (404) for an unknown target and `conflict` (409) if the workspace changed during a read. Retry a conflict by reopening the catalogue. Never switch websites automatically.

The [strict schemas](../packages/contracts/src/market-reader.ts) and [client tests](../tests/contracts/market-reader.test.ts) cover REST and the TypeScript MCP client 2.5.0 over local Streamable HTTP with profiles `2025-11-25` and `2026-07-28`. Run `node --test tests/contracts/market-reader.test.ts` from the repository root after installing dependencies. The test creates temporary PostgreSQL data and keys. These checks cover bearer keys only.
