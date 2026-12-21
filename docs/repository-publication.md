# Approve and verify a repository change

This server integration extends an existing Action Center proposal. It is off by default. Check the [runtime requirements](github-runtime.md), [GitHub adapter](github-forge.md) and [separate sandbox read approval](repository-read.md) before enabling it. An interactive workspace manager needs the agents module and access to the underlying task. API keys, MCP grants and agents cannot approve.

## Connection

The [repository routes](../apps/server/src/routes/repository.ts) use the prefix `/api/v1/workspaces/:workspaceId` and require both `X-Crawl-Session` and `X-Crawl-Access`. Read `GET /repository` for the current connection and revision. The [OAuth flow](../apps/server/src/github-grant.ts) verifies the signed selection, installer and installation. Each workspace has one repository slot. An installation stays with one organization even after disconnect. Send `action=disconnect` and the current `revision` to `POST /repository` to revoke the connection.

## One decision for one outcome

Send JSON to `POST /tasks/:packageId/repository`. The [contract](../packages/contracts/src/repository.ts) accepts four actions.

1. `review` takes the current `proposalId`. Show the returned outcome, access and check results to the manager. The server signs the exact proposal, run generation, membership, connection revision, branch or quarantine source, base, head, patch digest, operation and expiry. The token is valid for up to 24 hours. A second review supersedes it.
2. `approve` requires the opaque `token` and `confirmed=true`. The server consumes it once. Access `read` cannot publish. Access `pull_request` stops at a draft. With `merge`, this approval also covers the later merge. A proposal with instructions alone cannot create a branch.
3. `recover` reads an outstanding pull request or merge receipt. Repeating it never writes to the repository, starts a merge or runs a production check.
4. `reconcile` advances the approved operation. A draft can merge only with the same base, head and patch, passing checks and a successful crawl of the exact approved preview deployment. The merge records `applied`. The service waits for a successful production deployment of the merge commit on the workspace domain and records `verified` only after a live recheck. Existing evidence and impact measurements keep their own rules.

## Interrupted operations

A pending write is recorded before dispatch. If the response is lost, send `{"action":"recover"}`. This checks only the outstanding receipt and records a confirmed result locally. Repeat the same request if needed. Missing, inconsistent or inaccessible evidence leaves `draft_pending` or `merge_pending` in place with reason `unknown`. A `draft` or `merged` response ends this recovery step. Use `reconcile` separately only when you intend to continue the approved operation. If a branch may have been created without a matching pull request, leave the operation pending for investigation. Never reset a pending operation to force another write.

A new manager can recover evidence for an unchanged binding. A different manager or membership revision needs fresh consent before a further write. Changed revisions, failed checks or a failed preview require review. Disconnecting prevents further effects under that binding. Keep the original operation and independently verify any outstanding remote effect before reconnecting.

Run `node --test tests/db/repository.test.ts` against disposable PostgreSQL. All external effects in that suite are simulated.
