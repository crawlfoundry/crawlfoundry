# Prepare a signed stable update

This is the maintainer procedure for a reviewed Linux amd64 release. It produces files for a separate publishing decision. No job deploys, publishes or receives a private key. The design is in [ADR 0014](adr/0014-update-channel.md).

A local `corepack pnpm package` creates an unsigned source distribution and cannot establish release provenance. The bundle hash covers the contents of `dist`. Keep proofs outside it and verify a package independently before running its CLI. Supply `CF_RELEASE_PUBLIC_KEY` and `CF_RELEASE_EVIDENCE` at install, restore and update to select signed digests. Never set them on the running services.

Record [load and endurance](#load-and-endurance) on the isolated build before signing the release record.

## Before the build

Before every release, check the [Google Search Status Dashboard](https://status.search.google.com/products/rGHU1u87FJnkP6W2GwMi/history) against the [knowledge log](../packages/knowledge/content/knowledge/algorithm-updates-log.md) and [update list](../packages/contracts/src/google-updates.ts). Verify sources and dates, omit announcements without a start, mark ongoing rollouts with `(ongoing)` and a null end, and refresh the review date and coverage tests.

1. Complete [release-notes.json](../deploy/templates/release-notes.json) in the reviewed commit. Replace the unapproved date `YYYY-MM-DD` with the actual publication day. Supply the version, expected downtime and both languages. The [notes schema](../deploy/check-update.ts) accepts plain text. The stable channel requires an explicit `automation` value. This example uses a fictional version.
2. Supply an independently pinned Ed25519 public key in SPKI PEM format at `CF_RELEASE_PUBLIC_KEY`. Set `CF_PREDECESSOR_DIST` and `CF_PREDECESSOR_EVIDENCE` to the previous distribution and signed proof directory. Keep both versions and the key separate. A fixture predecessor cannot enter this channel.
3. Build from the clean commit using the pinned Node version and lockfile. Obtain the [signed release record and image attestations](../deploy/attestation.ts) separately. Set `CF_RELEASE_EVIDENCE` to that directory, including `measurements.jsonl`. Preload the exact tested images. Run `corepack pnpm package` and `corepack pnpm test:release`. Missing evidence blocks the release.

```json
{
  "version": "1.2.3",
  "published": "2026-03-01",
  "automation": "manual",
  "downtimeMinutes": 5,
  "en": {
    "features": [],
    "fixes": ["Report export"],
    "security": [],
    "breaking": [],
    "steps": ["Review the export settings."]
  },
  "de": {
    "features": [],
    "fixes": ["Berichtsexport"],
    "security": [],
    "breaking": [],
    "steps": ["Exporteinstellungen prüfen."]
  }
}
```

Use `manual` for migrations, a changed PostgreSQL image, major versions, breaking changes or operator steps. For `patch` and `feature`, specify downtime and all five lists in each language. Steps and breaking changes must be empty. Patches retain the minor version and require a fix or security change without new features. Feature releases increase the minor version and list new features. Each installation still checks local policy and compatibility.

### Publication files and security notices

Every new signed package, including the first installation, needs complete notes with at least one substantive line in each language. Remove placeholders and check the date and downtime. Empty categories are valid. Check both texts for accuracy and remove private information before signing.

For a confirmed security fix, include the optional `security-notices.json` under `deploy/templates` in the reviewed commit. Preserve earlier entries so subscribers can catch up. Use an array of objects with the following fields.

- Give each notice a stable, unique `id` of up to 64 uppercase letters, digits or hyphens, starting with a letter. Set `published` to its actual date in YYYY-MM-DD format.
- `affectedFrom` is inclusive and `fixedIn` is the first unaffected version. Use numeric major.minor.patch versions up to this release. Set `urgency` to `low`, `moderate`, `high` or `critical`.
- Write the remedy and any required upgrade steps in `de` and `en`, one plain text line per language, up to 500 characters. This package cannot carry an independent alert ahead of a fix.

For local output set `CF_RELEASE_PUBLICATION` to a new directory outside the package, proofs and channel before the final `test:release` command. The parent must exist. After the applicable checks pass, review `release.de.txt`, `release.en.txt` and `releases.atom`. The workflow keeps these files as a separate `publication` artifact during `verify`. After separate approval, add the text to the release page and host the feed at a stable URL with content type `application/atom+xml`. The feed contains this release and the included notices. Dates use midnight UTC.

The text and feed are for discovery. The signature covers the source files in the package. Verify the [signed channel locally or offline](public/update-policy.md) before acting. Keep its three files unchanged.

### First installation without an eligible predecessor

Set `CF_RELEASE_INSTALLER` to a new directory outside the distribution and the evidence directory before running `corepack pnpm test:release`. After a successful review the command rechecks the signatures on the copied files and builds `crawlfoundry-VERSION-operator.tar.gz` there. It includes the distribution and the five public proofs. Keep the measurements private and distribute the public key independently.

For the first signed installation package, leave both `CF_PREDECESSOR_*` variables and `CF_IMAGE_VERSIONS` unset. Export `CF_ISOLATED_INSTALL_TEST=yes` before `corepack pnpm package` and keep it set through the lab, signing request and verification. This selects the local 0.0.0 upgrade fixture. Run the existing fresh installation, proxy and recovery tests on disposable machines and obtain the full signed evidence for the package. Run `corepack pnpm test:release` against those inputs. Distribute this package separately after review. The fixture cannot enter a stable index. A later channel test requires a real signed predecessor whose CLI supports channel operations.

## Separate signing and verification

Reserve a positive `SEQUENCE` greater than every previously published value, including renewals. Choose a future `EXPIRY` in UTC Unix milliseconds. Keep the approved commit, release files, Node version, sequence and expiry identical for both passes. Use fresh output directories outside both distributions.

```sh
node tools/release-update.ts prepare "$DRAFT" "$SEQUENCE" "$EXPIRY"
```

The offline reviewer independently checks the exact `stable.json` against the approved release and sequence, including the archive name, byte length and SHA-256. Compare the locally reproduced bytes. Transfer only the checked index to the signing device. Sign the original UTF-8 bytes including the final LF with the established Ed25519 release key. An [OpenSSL example](https://docs.openssl.org/3.5/man1/openssl-pkeyutl/) for the offline device follows.

```sh
openssl pkeyutl -sign -rawin -inkey "$OFFLINE_KEY" -in stable.json -out stable.sig
```

Return only the 64-byte binary signature. Rebuild and verify on the release runner.

```sh
node tools/release-update.ts verify "$OUTPUT" "$SEQUENCE" "$EXPIRY" "$SIGNATURE"
```

The signature covers the index and its archive digest. Final acceptance must also pass one of the following checks before publication.

- For `manual` only, run `corepack pnpm test:release --manual-channel "$OUTPUT"`. This checks the signed versions and exact rebuilt bytes. It rejects automatic offers.
- For `patch` or `feature`, run `CF_ISOLATED_INSTALL_TEST=yes corepack pnpm test:release --channel "$OUTPUT"` on a disposable Linux amd64 host dedicated to the lab. This also supports manual offers. Provide a local Docker socket, Compose, OpenSSL, free loopback ports 3410 and 3411, both releases' pinned images, Nginx and the [pinned Playwright image](../tests/release/browser.ts). Block outbound traffic during the test. Keep all release inputs read-only.

The [lab](../tests/release/proxies.ts) starts with a separate installation behind Caddy. It kills the signed update controller at `start`, after migration. The journal must match the new instance and the fingerprint of the exact archive from that upgrade. The previous signed controller restores that archive into a new directory. The test checks quarantine, a new epoch, source retirement, revoked sessions and keys, an archived file, retained work, an erasure and a new audit behind Nginx. This is a manual recovery drill. Never run the previous image against the upgraded database.

Two further installations of the signed predecessor must complete the upgrade behind Caddy and Nginx respectively. Each run verifies a backup, previews the local signed offer and requires refusal outside a maintenance window. It uses `apply-channel --automatic` for eligible releases or confirms the previewed sequence for a manual update. It checks the upgrade archive, target version, previous asset, two open browser contexts, event stream, stored audit and token revocation. Keep the workflow log for all three runs and the final signed file comparison with both versions, sequence, policy and archive digest.

For a local check, `node --test tests/fast/update-channel.test.ts tests/fast/update-admission.test.ts` runs the signed controllers with ephemeral keys and a simulated Docker engine and database. The [local installation tests](#local-installation-tests) use a test predecessor. The signed release still needs its own acceptance.

On failure stop, check the inputs and discard the incomplete output. After independent approval distribute exactly `stable.json`, `stable.sig` and `crawlfoundry-VERSION.json.gz` together. The archive contains regular files from `dist/` and five proofs under `evidence/`. Keep raw measurements and the trusted key separate. Never replace the archive for an existing version. Renew only with a higher sequence and a new signature.

## Local installation tests

These optional tests run real containers from a [source checkout](../CONTRIBUTING.md#set-up-the-source-checkout). Use a disposable Linux amd64 host with a local Docker socket, Compose and preloaded images. Keep it separate from any installation you use. Start in the repository root with a clean shell, without release credentials or test overrides.

Reserve loopback ports 3410 and 3411. Install OpenSSL for the Nginx certificate. Even the fresh Caddy check verifies that Nginx is available. The browser test also needs the [Playwright image](https://playwright.dev/docs/docker) that matches the checkout.

### Load the test images

While the test host is online, pull the five [base and proxy images](../deploy/templates/images.json) and the [browser image](../tests/release/fixture-images.ts) by digest. Skip this step if the same images are already available locally.

```sh
(
  set -eu
  node deploy/start.mjs --check
  for name in node postgres valkey caddy nginx
  do
    ref=$(node -p "const p = require('./deploy/templates/images.json').$name; p.image + '@' + p.manifest")
    docker pull --platform linux/amd64 "$ref"
  done
  docker pull --platform linux/amd64 mcr.microsoft.com/playwright:v1.66.0-noble@sha256:53d5d5e3cd8179ce4918b00797931f5bc2c4ea4963349bef423e6d43628308e9
)
```

Stop if any step fails. The installation tests use the local images. They accept the exact Linux amd64 image ID or the pinned platform manifest, depending on the Docker image store.

### Run the checks

Run the following commands in order with the dependencies and images already installed. They cover a clean install, recovery from a backup, an interrupted upgrade and an upgrade with open browser tabs through both Caddy and Nginx.

```sh
CF_ISOLATED_INSTALL_TEST=yes corepack pnpm test:install:fresh &&
  CF_ISOLATED_INSTALL_TEST=yes corepack pnpm test:install &&
  CF_ISOLATED_INSTALL_TEST=yes corepack pnpm test:install:browser
```

The upgrade tests build their own predecessor, version `0.0.0`. Run them before collecting release signatures. To repeat a fresh test on an existing signed package, keep `dist` intact and use `CF_ISOLATED_INSTALL_TEST=yes CF_TEST_PROXY=caddy node tests/release/installation.ts --fresh`. Repeat with `CF_TEST_PROXY=nginx`.

## Optional manual workflow

Select `proxy_lab` during `verify` only when the disposable host meets the lab requirements. Without this option the workflow can return a verified manual offer only.

The [workflow](../.github/workflows/release.yml) accepts the default branch only. Protect the `stable-release` environment with reviewers and a default-branch policy. Use an isolated [single-job runner](https://docs.github.com/en/actions/reference/security/secure-use) restricted to this reviewed workflow, labelled `cf-release`, with Linux x64, Docker Compose, Gitleaks 8.30.1 and the tested images. Keep the inputs read-only outside checkout and temporary directories. Set environment variables `CF_RELEASE_PUBLIC_KEY` and `CF_RELEASE_ROOT`. The latter contains `evidence/`, `previous/dist/` and `previous/evidence/`. Add `stable.sig` at that root for the second pass.

Dispatch `prepare`, review the unsigned artifact offline, then dispatch `verify` with the same commit, sequence and expiry. Only the verified artifact is eligible for publication. The workflow retains artifacts for seven days. The local round trip uses `node --test tests/fast/release-update.test.ts` and temporary keys.

## Publish installation images

The manual workflow `images.yml` builds x64 and ARM images, mirrors the pinned base images, pushes everything to the GitHub registry and signs each digest with the identity of the workflow. The installer image contains the digests of all other images. Its signature therefore covers the complete installation. The latest Verify push or manual run on main must have succeeded for the exact commit. The publishing job reads the paginated GHCR version list and verifies the installer digests with Cosign before reading their manifests. It checks the newest version and earlier versions independently. Missing proof, a changed migration prefix or an attempt to publish an older version blocks publication.

The same release builds `computer` for both architectures and publishes `computer-package` as a Compose artifact. The latter pins the former by digest. Both are signed and recorded in the installer, outside the server images. Make both packages readable by users after review. Before announcing availability, check a real run per program, including tool restrictions, the tunnel, allowed hosts and sign-in renewal, failure messages and download checksums.

### Updating published installations

Wait for the fresh installations and the upgrades from 0.0.5 and 0.0.6 on both architectures before distributing the new digest. Each upgrade sets up an account, performs the backup and trial restore, then checks the target version, backup and restart. Publishing and verification use standard GitHub-hosted runners, free for this public repository. Registry writes precede the installation checks. If any check fails, withhold the digest and investigate before publishing a new version.

Use the [manual update](public/installation.md#update-published-images) with the verified installer digest. Keep the old image, recovery key and update archive for [recovery](public/recovery.md#return-to-the-previous-version). This path does not confer stable status. The independent signing path still requires 168 hours. Only an explicit isolated test (`CF_ISOLATED_INSTALL_TEST=yes` during packaging and verification) selects the 0.0.0 fixture for the first independently signed package. Published images reject fixtures.

### Verify the installer

Protect the environment `published-images` with a required reviewer. Signing records the repository, workflow and digests in the public Sigstore log. A version that is already published is refused. The workflow also stops if the registry gives no clear answer.

```sh
cosign verify ghcr.io/crawlfoundry/crawlfoundry@sha256:DIGEST \
  --certificate-identity https://github.com/crawlfoundry/crawlfoundry/.github/workflows/images.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

For a rehearsal without publishing, push to a local registry with a builder that can reach it.

```sh
node tools/release-images.mjs --registry localhost:5000/crawlfoundry --tag 0.0.0-test --builder BUILDER
```

## Load and endurance

Use the [Linux workload controller](release-soak.md) to check the lab and start the recorder with the measured workloads.

The private evidence for one build is a continuous version 1 `measurements.jsonl` with [these events](../tools/release-load.ts). A separate workload controller must observe the actual isolated Linux amd64 installation. Keep its process, clock and output pipe running through all worker restarts. Confirm the machine limits and running image digests independently. The recorder can verify the event sequence, identities and arithmetic. The lab operator remains responsible for accurate probes and the completeness of the observed events.

### Capture

In a clean checkout select the signed predecessor as described [before the build](#before-the-build). For the [first installation](#first-installation-without-an-eligible-predecessor) export `CF_ISOLATED_INSTALL_TEST=yes` before packaging and keep it set through verification. Both `--lab` and `--signing-request` require exactly one eligible predecessor.

Build the distribution and preload the images. Supply a private JSON object mapping `app`, `worker`, `browser`, `postgres`, `valkey` and `proxy` to their six pinned registry references with digests. Use a new directory outside the checkout for each output. Compare the printed fingerprint with the one from the running deployment. Abort on any build change.

```sh
node tools/release.ts --lab "$IMAGES" "$LAB"
CF_ISOLATED_INSTALL_TEST=yes node tools/release-observations.ts --record "$LAB/build.json" "$LAB" < "$LAB_EVENT_PIPE"
node tools/release-observations.ts --summary "$LAB/build.json" "$LAB"
```

After independent acceptance put only the observed `independentInstaller`, `caddy`, `nginx`, `restore`, `isolatedNetwork` and `mcp` fields of the [record](../deploy/attestation.ts) in `$LAB/checks.json`. Run `node tools/release.ts --signing-request "$IMAGES" "$NEW_REQUEST" "$LAB/checks.json"`. This rechecks the build against the full measurement stream and derives the load summary. It never signs. Have the offline signer review and sign the exact bytes of `release.json`, `app.target`, `worker.target` and `browser.target` with Ed25519. Place the original `release.json` and the four raw signatures (`release.sig`, `app.sig`, `worker.sig`, `browser.sig`) beside the measurements. Set `CF_RELEASE_EVIDENCE` to that directory, supply the public key independently and run `corepack pnpm test:release`. Keep the lab directory private.

Connect a private, live pipe to the workload controller. Use `labProbe(runningBuild, writeLine)` from [the recorder](../tools/release-observations.ts). Send each event with `probe.report(event)`. Run interactive reads through `await probe.read(mode, query, checkedRequest)`. Resolve the callback only after validating the response and tenant scope. Abort on an error. Only timing and query type enter the pipe. Other controllers can send the same compact JSON objects with fields `build` (fingerprint) and `event`, one LF-terminated line each. Never send credentials, URLs, response content or customer data.

The recorder creates a new file, assigns the run UUID, consecutive sequence, UTC Unix milliseconds and monotonic elapsed milliseconds. It accepts a maximum of 1 GiB and 2,048 bytes per line. Stop on interrupted sampling. Preserve the partial file for diagnosis and restart in a fresh directory. Replaying a saved stream cannot supply elapsed time.

### Workload and checks

1. Send `start` with `suite` set to `release`, four CPUs, 8 GiB, the configured worker `slots` and a dedicated lifetime `jobLimit` for both cohorts. Start with empty counters. Include the same readings in `start`, `health` and `finish`. Sample at least once every five minutes and after each restart. Use the actual worker start time `workerStartedMs`, cgroup peak `peakBytes` for the whole stack, `oomKills`, queue `active` and `queued`, job budget `held` and `used`, `databaseBytes` and `logBytes`. Require 168 hours on both clocks, ten distinct observed worker restarts, bounded concurrency and no memory kill. Review database, backlog and log growth independently.
2. Follow the [queue workload](../tools/measure-queue.ts). Report each unique accepted operation as `accepted` with its UUID. With processing paused, confirm at least 1,000 simultaneously due jobs in the queue and send `burstDue` with that exact count in `due`. Resume processing. Report one terminal `completed` per ID with `success` from the actual outcome. Include at least 100 `queue` dashboard reads while jobs are pending.
3. Drain the burst and spread another 50,000 or more short jobs across all 24 hours. The first new admission opens the rolling day. Only jobs both admitted and successfully finished within that day count. Exhaust the dedicated limit, then send the HTTP status and error of one extra attempted admission in `overBudget`. Require a 4xx `limit_reached`. All work must reconcile to the budget, with zero losses or overages.
4. After the synthetic rehearsal, measure actual authorized HTTP crawls separately in `plain` and `rendered` modes. Send `crawl` with mode, ID and transport `http` on registration and `crawled` with the ID and verified page count on success. For each mode complete one baseline of at least 10,000 pages. Then register four or more overlapping runs. During overlap take at least 100 reads each of `dashboard`, `summary`, `details` and `board` as in [the audit test](../tools/measure-audit.ts). The result takes the lower baseline page count and lower peak overlap across modes. It takes the highest nearest-rank p95 of all query groups including the queue dashboard. Each must be below 300 ms.
5. Send `finish` with the drained counters and close the pipe. Independently recompute the summary. Copy the exact `load` object including the SHA-256 digest of the original bytes into the release record before signing. Keep the raw file out of the public update channel. The release gate rejects a different signed value, build or digest. Existing local benchmarks, accelerated runs and `fixture` tests provide no release evidence.
