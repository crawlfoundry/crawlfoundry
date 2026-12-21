# Enable a GitHub App on a self-hosted server

For isolated read access in a Linux lab, use the [repository profile](repository-read.md#start-and-stop-the-profile) after setup. It limits the integration to read-only work.

The [bootstrap](../apps/server/src/github-runtime.ts) is off by default. Keep GitHub credentials and App configuration out of every worker and sandbox. The operator supplies the GitHub App, its network policy and any independent deployment infrastructure. Starting the application makes no GitHub request.

## Configure the application

1. Follow the [adapter requirements](github-forge.md). Select exactly one repository for the installation. Grant only the permissions needed for the chosen actions. For writes enforce branch protection with current checks, an up-to-date base, no bypass and no direct pushes. Review the CI effects of creating a branch. Register the exact OAuth callback `https://app.example/api/v1/github/callback` for the public application origin. Route the authorization and callback to the same process. Pending grants expire after ten minutes or on restart.
2. Store the following JSON as a protected file named `github-app` at `/run/secrets/github-app` in the broker container only. Use a private, read-only mount owned by UID 10001 with mode `0400`, a regular file up to 128 KiB, and no links. Supply the numeric App and bot user IDs separately. Use the actual installation epoch, a private RSA App key of at least 2048 bits and JSON-escaped PEM newlines. Keep all private material in a secret manager, out of source, logs and images.

```json
{
  "origin": "https://app.example",
  "epoch": "<CF_EPOCH>",
  "appId": 78,
  "botId": 79,
  "clientId": "<client ID>",
  "clientSecret": "<OAuth secret>",
  "privateKey": "<RSA PEM>",
  "repositories": [
    {
      "connection": {
        "organizationId": "<UUID>",
        "workspaceId": "<UUID>",
        "installationId": 23,
        "repositoryId": 45,
        "owner": "demo",
        "repo": "site",
        "root": "web",
        "baseBranch": "main",
        "access": "merge"
      },
      "previewOrigin": "https://preview.example",
      "productionOrigin": "https://site.example"
    }
  ],
  "relay": {
    "origin": "https://relay.example",
    "token": "<32 random bytes in lowercase hex>",
    "publicKey": "<relay Ed25519 SPKI PEM>"
  }
}
```

3. Use a single exact entry per workspace. An installation belongs to one organization. The server checks every field, including access and root, before authorization and on subsequent reads and writes. The database supplies the revision. For `read` or `pull_request`, omit both site origins and omit `relay` if no entry allows `merge`. For `merge`, provision the independent checks below first. All origins must be distinct, public HTTPS origins without a port, path or trailing slash. Production must equal the workspace origin.
4. Start the [broker](../apps/server/src/github-broker-main.ts) first in a separate Linux container, using the same application image and `node src/github.mjs`. Run as UID/GID 10001 with a read-only root filesystem and no capabilities, database credentials, application signing secrets or shared process namespace. Set `CF_ORIGIN` and `CF_EPOCH` to the installation values. Set `CF_GITHUB_APP=1` on both services. For the optional [quarantine collector](github-quarantine.md), set `CF_GITHUB_QUARANTINE=1` and mount its inputs only on the broker.
5. Give the broker an empty private directory `/run/cf-github`, owned by 10001:10001 with mode 0750. Mount it read-only at the same path in the application, which runs under a different UID with supplementary group 10001. Its only endpoint is `broker.sock` (0660). After a crash check ownership and inactivity before removing a stale socket. Never share this mount with workers. Start the application and use [interactive authorization](repository-publication.md). For [approved reads](repository-read.md), the [lab overlay](../deploy/sandbox/repository-lab.yaml) restricts the broker to read-only connections, OAuth, version and file reads. The isolated agent receives only the separate file-service socket. To retire the integration, stop both services, remove the switches and mounts, revoke credentials and restart the regular application.

The application handles the user session, the authorization code and the PKCE verifier. The broker performs the OAuth exchange and installation check. Neither bearer tokens nor signing keys return to the application. The broker independently pins each connection and accepts only named operations. The application remains trusted for database permissions and business approvals. A compromised application can request operations within the broker’s allowed scope. Keep the installation narrowly permissioned and retain independent repository protections. Each write needs a fresh confirmation. If the socket breaks after a request may have been sent, use read-only recovery before considering another action.

Block direct GitHub and relay access from the application and workers. Restrict broker egress to `api.github.com`, the exact OAuth token endpoint on `github.com`, and the configured relay. TLS uses the original hostname and a checked public address. Redirects, mixed private DNS answers and compressed responses fail. Strip authorization, codes, callback queries and bodies from proxy logs. Keep the signing secret and epoch stable across application replicas. OAuth and approval keys derive separately from the server connection key.

## Deploy an independent verifier for merges

The [relay module](../apps/server/src/github-runtime-relay.ts) exports a Fetch handler. It starts no listener. Host it separately with the project's pinned Node runtime and dependencies. Keep it outside the application, agent, site and build environments. Route only `POST /v1/check-deployment` on its exact HTTPS origin to the handler. Enforce an ingress allowlist, rate and concurrency limits, a 64 KiB request limit and a 30 second timeout. Restrict its egress to the configured site origins.

```js
import { createDeploymentRelay } from './apps/server/src/github-runtime-relay.ts'

const handle = createDeploymentRelay(relayConfig)
// Pass each authenticated HTTPS Request to handle and return its Response unchanged.
```

Supply a separate protected `relayConfig` object containing only `origin`, `token`, `privateKey` and `repositories`. Match the application's relay origin and random token. Use the relay's Ed25519 private key in PKCS#8 PEM. Independently configure each allowed merge entry as above, adding `edgePublicKey` (the hosting layer's Ed25519 SPKI PEM) alongside the two origins. Never copy the application's credentials. Synchronize clocks within five seconds.

The hosting layer needs its own independent Ed25519 private key. Serve the current GitHub `Preview` or `Production` deployment at its configured origin and report that origin as the deployment URL. The trusted hosting layer must identify the exact deployment that produced the response. Ignore caller-supplied identity and strip any site-supplied evidence. For relay probes sign the actual uncompressed bytes before sending them. Only the challenge nonce comes from the incoming headers.

```js
import { signDeploymentPage } from './apps/server/src/github-runtime-relay.ts'

const signature = signDeploymentPage(hostKey, {
  nonce: request.headers.get('x-crawl-foundry-challenge'),
  purpose: deployed.purpose,
  url: deployed.absolutePageUrl,
  head: deployed.commitSha,
  deploymentId: deployed.githubDeploymentId,
  body: responseBytes,
})
responseHeaders.set('x-crawl-foundry-deployment', signature)
```

Use the private Node `KeyObject` as `hostKey`, the canonical absolute URL for the served route, `preview` or `production`, the 40-character lowercase commit SHA and numeric GitHub deployment ID. Do not cache signed responses or expose signing keys to repository code. If the platform cannot supply trusted deployment metadata, leave merging disabled.

The relay requests every affected path anonymously. Each response must be HTTP 200 and UTF-8 HTML, at most 1 MiB per page and 8 MiB total. Allow 1–50 distinct public page paths without query or fragment. Supply each path or absolute production URL and a nonempty `after` value. After NFC and whitespace normalization it must equal a single title, meta description or H1. Duplicate fields, an unchanged `before` value, refreshes and unprovable results block verification. This checks static HTML. Script rendering and other changes have no automatic proof here.

The relay signs the exact challenge hash, time and observed page digests. The challenge binds the tenant, workspace, connection revision, package, proposal, deployment, page order and fresh nonce. The broker compares the expected text. Run `node --test tests/fast/github-runtime.test.ts` for local acceptance with ephemeral keys and simulated responses. It provides no live GitHub or hosting verification.
