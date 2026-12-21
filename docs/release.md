# Prepare a signed stable update

[Deutsch](de/release.md) · [Release requirements](../CONTRIBUTING.md) · [Update design](adr/0014-update-channel.md)

This is the maintainer procedure for a reviewed Linux amd64 release. It produces files for a separate publishing decision. No job deploys, publishes or receives a private key.

Record [load and endurance](release-load.md) on the isolated build before signing the release record.

## Before the build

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

### First installation without an eligible predecessor

For the first signed installation package, leave both `CF_PREDECESSOR_*` variables unset. The build uses the local 0.0.0 upgrade fixture. Run the existing fresh installation, proxy and recovery tests on disposable machines and obtain the full signed evidence for the package. Run `corepack pnpm test:release` against those inputs. Distribute this package separately after review. The fixture cannot enter a stable index. A later channel test requires a real signed predecessor whose CLI supports channel operations.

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

For a local check, `node --test tests/fast/update-channel.test.ts` runs the signed controllers with ephemeral keys and a simulated Docker engine and database. `corepack pnpm test:install:browser` runs the recovery drill and both proxy upgrades with the local test predecessor on the isolated Linux host. The signed release still needs its own acceptance.

On failure stop, check the inputs and discard the incomplete output. After independent approval distribute exactly `stable.json`, `stable.sig` and `crawlfoundry-VERSION.json.gz` together. The archive contains regular files from `dist/` and five proofs under `evidence/`. Keep raw measurements and the trusted key separate. Never replace the archive for an existing version. Renew only with a higher sequence and a new signature.

## Optional manual workflow

Select `proxy_lab` during `verify` only when the disposable host meets the lab requirements. Without this option the workflow can return a verified manual offer only.

The [workflow](../.github/workflows/release.yml) accepts the default branch only. Protect the `stable-release` environment with reviewers and a default-branch policy. Use an isolated [single-job runner](https://docs.github.com/en/actions/reference/security/secure-use) restricted to this reviewed workflow, labelled `cf-release`, with Linux x64, Docker Compose, Gitleaks 8.30.1 and the tested images. Keep the inputs read-only outside checkout and temporary directories. Set environment variables `CF_RELEASE_PUBLIC_KEY` and `CF_RELEASE_ROOT`. The latter contains `evidence/`, `previous/dist/` and `previous/evidence/`. Add `stable.sig` at that root for the second pass.

Dispatch `prepare`, review the unsigned artifact offline, then dispatch `verify` with the same commit, sequence and expiry. Only the verified artifact is eligible for publication. The workflow retains artifacts for seven days. The local round trip uses `node --test tests/fast/release-update.test.ts` and temporary keys.
