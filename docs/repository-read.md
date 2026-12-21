# Approve selected source files for a sandbox check

A [GitHub connection](github-forge.md) alone gives an agent no access to the source files. An [isolated check](sandboxd.md) can read selected files for a manually started task. It requires the GitHub integration, the local file service and the isolated worker. The default installation keeps this access off.

## Require a static HTML check before model spending

On a self-hosted installation, the operator with workspace management access can request this one check for a task already assigned to an active maker. The VM reads every selected `.htm` or `.html` file. Each file must contain exactly one canonical link, in an explicit `<head>`, with an absolute HTTP or HTTPS target that includes a host and no credentials. This checks static markup. It cannot establish the rendered DOM, target availability or indexation.

1. Inspect the files and commit. In the signed-in session, send the following example body with your own connection details to `POST /api/v1/workspaces/:workspaceId/tasks/:packageId/start`. Include `X-Crawl-Session` and `X-Crawl-Access` on both requests.

   ```json
   {
     "quote": true,
     "repositoryCheck": {
       "kind": "html_canonical",
       "repositoryId": 84,
       "revision": 1,
       "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
       "paths": ["web/index.html", "web/about.htm"]
     }
   }
   ```

2. Verify the returned selection, model, rates, maximum in EUR cents and expiry. To approve, send a second JSON body to the same address. Omit `quote`. Copy `maximumCents`, set `key` to a new UUID and include only `proof` and `expiresAt` from the offer in `direct`. Copy `repositoryCheck` in full, preserving file order, and add `"confirmed": true` **inside** that object. The start and read approval are saved together. No additional grant is needed. A repeated submission with the same key cannot extend the approval or start another run.
3. Use the returned `wakeId` to revoke as described below. Read the task with `GET /api/v1/workspaces/:workspaceId/tasks/:packageId`. A `checked` step shows `HTML canonical: pass` if every file met the rule or `HTML canonical: fail` if at least one did not. The separate `result` contains the model's suggested next step.

The VM check is free. Only a valid verdict allows one budgeted model request to the operator's account. The model sees the rule and verdict alone. A missing file, unavailable VM, revocation or expired approval before dispatch stops the request. The earlier of the offer deadline and the five-minute read deadline applies. Revocation after dispatch prevents publication but confirmed costs still count. If the response is lost, check the task and reuse the original request key. Resolve any pending charge before starting again. After a restore, get a fresh quote and approval.

## Optional read access on an ordinary start

An ordinary start without `repositoryCheck` can proceed without reading files. Adding permission later does not require the agent to read them.

1. As a member with workspace management access, request **Start now** on a task assigned to an active maker. The usual cost and budget checks apply to the run.
2. Inspect the contents and the commit. Only the person requesting that start can confirm this additional read in an interactive session. Approval lasts five minutes from confirmation and covers one run generation and at most one fetch. Repeating the request does not extend it.
3. Any authorized manager of the same workspace can revoke approval. The service discards files from an in-flight fetch. The worker checks access before and after the read, every 500 ms during execution and before returning the result.

The [session route](../apps/server/src/routes/repository-read.ts) uses `POST /api/v1/workspaces/:workspaceId/tasks/:packageId/repository-read` with `X-Crawl-Session` and `X-Crawl-Access`. To confirm, send `action=grant`, `confirmed=true`, the `wakeId` returned by the start request, `repositoryId`, the connection revision `revision`, the full commit hash `commit` and the ordered array `paths` in the JSON body. Revocation needs only `action=revoke` and `wakeId`. The response contains the status, wake ID and, for an approval, its expiry in UTC Unix milliseconds. Neither action starts another run or creates a charge.

## Choosing files

The [file rules](../packages/contracts/src/repository-source.ts) allow up to 16 regular UTF-8 text files of at most 16 KiB each and 64 KiB total. Paths start at the repository root. For a configured subdirectory of `web`, an example path is `web/src/header.ts`. Exclude directories, wildcards, hidden files, executables and symbolic links. Inspect every file for secrets and confidential data before confirming. The automatic filter recognizes only known patterns.

The local service checks the [approval](../packages/database/migrations/repository_read.sql) against the active run generation, assignment, membership and exact connection. The GitHub adapter compares the base branch tip to the approved commit before and after fetching the files. A change blocks delivery. The guest receives read-only files under `/source`. Credentials and internal approval keys stay outside the guest.

Run `node --test tests/db/repository-read.test.ts` to check approval in a disposable PostgreSQL instance with a simulated file fetch. Live GitHub access and VM startup need separate acceptance tests.

## Check the local installation

On the dedicated Linux x64 test host, run `node cf.mjs repository-check --home /srv/crawlfoundry` from the matching distribution. The command accepts no launch approval. The app and regular workers must be running and the isolated agent must be stopped. Use the local system Docker socket with `DOCKER_HOST` and `DOCKER_CONTEXT` unset. Signed installations require `CF_RELEASE_EVIDENCE` and `CF_RELEASE_PUBLIC_KEY` pointing to the matching evidence and independently obtained public key.

The check compares package templates, release metadata, running images and isolated keys. A read-only PostgreSQL transaction checks installation state, migration digests and role grants. The command also checks the merged Compose profile, empty socket directories, broker file ownership and mode, and the empty `<installation-id>-github-egress` network. The [sandbox service](sandboxd.md) must already be running with the matching systemd unit and KVM. The local socket probe sends no job.

Success returns `status: checked` and `started: false`. A verified signature is reported as `source: signed` and a local build as `source: local`. If a prerequisite fails, correct it and repeat the check. It leaves installation files unchanged and starts no services, guests or paid work. Check GitHub access, actual firewall rules and guest startup separately.

## File service in a Linux lab

### Start and stop the profile

Use a dedicated Linux x64 test host with KVM, systemd and local Docker. Install the reviewed [sandbox unit](sandboxd.md) and follow [agent isolation](agent-key.md) through database setup. Keep the app and regular workers running with the agent stopped. Use an HTTPS domain on port 443 and the same package evidence as for preflight.

Put the [test GitHub App](github-runtime.md) configuration for this origin and epoch in `$dir/secrets/github-app`. Use a regular file owned by UID 10001 with mode 0400. Grant read-only access. Prepare an empty local bridge network named `<installation-id>-github-egress` and restrict outbound traffic at the firewall. The controller checks network type and occupancy. Verify the filtering rules separately.

Review pending work, schedules and budgets before confirming. The app container is briefly replaced. Approved jobs can incur model charges.

```sh
dir=/srv/crawlfoundry
node dist/cf.mjs repository-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
```

The controller prepares the socket directories and sandbox service. It starts the GitHub service, app and agent in that order. Each job still requires a separate file grant. Verify remote file access and model responses separately.

Drain jobs before an update or restore. Run `node dist/cf.mjs repository-stop --home "$dir"` to return a previously running app to its regular profile. Repeat the command if interrupted. If ownership is uncertain, use `stop` to halt the installation and check ownership. Leave the session journal and sockets intact. A full stop never starts the app. After restart the profile stays off until you confirm it again.

### Manual component checks

Combine the isolated [agent profile](../deploy/sandbox/agent-lab.yaml) with the [repository overlay](../deploy/sandbox/repository-lab.yaml). On a dedicated lab host, create an empty `/run/cf-repository` with UID/GID 1000 and mode 0700. Only the app container can write to it. Mount it read-only in the agent. Give the [test GitHub App](github-runtime.md) a separate test repository and a dedicated outbound network. Restrict its egress at the firewall to required GitHub and verification destinations before setting `CF_GITHUB_EGRESS_NETWORK` to that network name. A default installation has no such access.

Set `CF_REPOSITORY_SOCKET=1` on the app and isolated worker to enable the [file service](../packages/core/src/repository-socket.ts). The app creates `worker.sock` with mode 0600. Each connection carries one short-lived permit and at most one reply. The database checks the grant again during the fetch. On failure the service closes the connection without any file contents. There is no TCP port. If a crash leaves a socket behind, stop both services and verify ownership and inactivity before removing it. Never replace a live socket.

The integration test uses a local named pipe on Windows. It sends two simultaneous requests with one permit. Only one request receives the approved files. Verify Linux permissions and network controls separately with the lab overlay.
