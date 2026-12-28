# Signed updates

## Stable channel

Run commands on the installation host as its operator. Nothing runs in the background by default. Keep the current package, its evidence and the recovery key. Obtain the Ed25519 public key independently of the download host. Choose one HTTPS directory, for example `https://github.com/OWNER/REPOSITORY/releases/latest/download` or your own mirror. The host sees your IP. Checks send no installation, version or workspace identifiers.

```sh
site="$HOME/crawl/instance"
controller="$PWD/dist/cf.mjs"
channel="https://updates.example/stable"
export CF_RELEASE_PUBLIC_KEY="$HOME/crawl/keys/release.pem"
node "$controller" check-channel --home "$site" --source "$channel"
```

Replace the example paths and address. The installed controller checks `stable.json`, `stable.sig` and the named archive. It verifies sequence, expiry, archive size and hash, the signed package and image attestations. It stores the latest accepted index identity in `stable-state.json` and verified releases under `updates/VERSION` in the installation. Keep these private. Review the signed notes in your language, compatibility, downtime, last backup and last test restore. Checking never launches the new controller.

## Manual installation

Proceed only with `status: available`. Replace 17 with the exact `sequence` you reviewed. Reserve a new backup file in an owner-only directory outside the installation. Add `--key FILE` if you use a custom recovery key. Stop and drain agent jobs before maintenance.

```sh
sequence=17
archives="$HOME/crawl/archives"
mkdir -p -m 700 "$archives"
archive="$archives/previous-$sequence.cfb"
node "$controller" apply-channel --home "$site" --source "$channel" \
  --sequence "$sequence" --confirm --archive "$archive"
```

Installation rechecks the offer and the local state. A changed offer needs a new review. The verified controller obtains the exact signed image digests, drains work and restores a fresh encrypted backup in quarantine before migration. On success use the reported `controller` for subsequent operations and retain its `evidence` path. Check `status` and the site before restarting optional [agents](agent-key.md).

## Separate opt-ins

For notifications only, schedule the following command in your existing host scheduler. Send its output to your monitoring system. A newly available offer prints once and writes `last-update-notice.json` inside the installation. No mail is sent by the controller. Failures still produce output.

```sh
node "$controller" check-channel --home "$site" --source "$channel" --notify
```

Each `--notify` check also refreshes the private installation operator diagnostics, even if the command has already printed this offer. The preview expires with the signed index or after 24 hours, whichever comes first. A failed verification replaces the offer with an unknown status. If the operator service is unavailable, the previous check can remain visible until expiry. Check its time and repeat the command. Older installations keep their host notifications. The app never contacts the channel or installs an update.

For unattended installation, first test recovery and interruption handling behind your proxy. Schedule a separate invocation only during maintenance. Use `patch` solely for security and bug fixes or `feature` solely for compatible feature releases. To approve both, schedule each independently at different times. The expected downtime must fit the remaining UTC window. Supply the currently installed signed predecessor on the first run. Subsequent runs use the matching cached release. Never overlap backups or maintenance jobs.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch CF_UPDATE_WINDOW_UTC=03:00-04:00 \
node "$controller" apply-channel --home "$site" --source "$channel" --automatic \
  --archive "$archives/pre-update-$(date -u +%Y%m%dT%H%M%SZ).cfb"
```

Without these opt-ins, leave the timers disabled. Exit 0 indicates `current`, `available` or `installed`. Exit 2 indicates a blocked or uncertain check or a deferred schedule. Read `next`. Exit 1 indicates an error. Stop automatic runs on error and alert the operator. Missing evidence, changes to the schema or PostgreSQL image, manual release steps and an unverified backup prevent unattended installation. The controller also compares running containers with the expected images. A running agent defers automatic maintenance because restarting it requires approval.

### Before stopping services

A scheduled `check-channel` or `apply-channel` can keep its original command across compatible updates if the starting controller supports handoff. After an upgrade, it verifies the installed package against the digest saved on successful startup, the public key, running configuration and migration history. It hands over to that version under the same lock. Keep `installed-bundle` and the installed version under `updates/`. If the proof is missing or the schema or controller protocol changes, stop the schedule, check recovery and switch to the verified installed controller. Give each run a new archive path.

Use the controller matching the installed version. Automatic updates check running images and service health both before and after the image downloads. Immediately before maintenance the signed index must still be valid and the expected downtime must still fit the UTC window. A controller without this final check, an expired window or a failed active profile defers the update before any drain or backup. Downloaded images may remain cached.

## Offline and recovery

Offline, transfer all three files together, preload the signed image digests and pass the local directory as `--source` with `--offline` to both commands. Withdrawals become visible only on the next import. After independently confirming a key replacement, pass `--trust-key HEX --confirm` to `check-channel` with the SHA-256 fingerprint of the new public key in DER SubjectPublicKeyInfo format. Keep the sequence increasing.

Before migration a failed test restore resumes the previous version. After migration starts there is no automatic rollback. If `update.json` remains, stop automation. Inspect its `after.version`, `phase` and `path`. Resume with the exact verified controller, archive and recovery key. Replace the sample version and archive path. For automatic upgrades, a failed enabled profile or mismatched running image keeps the marker at `start`. Repair the service or image and resume explicitly. This repeats startup and verification without repeating the migration. Disabled profiles are ignored.

```sh
target="$site/updates/1.0.10"
CF_RELEASE_EVIDENCE="$target/evidence" \
node "$target/dist/cf.mjs" update --home "$site" --archive "$archive" --offline
```

If continuation fails, keep the old and new packages. Stop the source, [restore the verified backup into a new directory](recovery.md) with the matching package, reconcile access and external actions, then resume explicitly. Later writes may be lost.

## Source builds and skipped releases

Keep the verified operator archive for each supported release alongside its versioned assets. The release workflow creates `crawlfoundry-VERSION-operator.tar.gz` only after verification. Publish it separately when approving that release. A temporary workflow artifact expires. Extract the selected archive into a fresh private directory and check that the publisher still supports this version. Never run its controller before the installed controller verifies the package with your independent key.

Update a local source build with [newer source](installation.md#update-from-source). To move it to a signed release, provide the signed operator package of the installed version. Only a matching source label on all three local images, matching database, cache and proxy images and the exact database migration history allow a manual transition. Keep the local images and both packages until recovery is proven. A modified build or missing proof requires a separate migration plan.

```sh
export CF_PREDECESSOR_DIST="$HOME/crawl/installed/dist"
export CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed/evidence"
node "$controller" check-channel --home "$site" --source "$channel"
```

When the result names a `requiredVersion`, use that exact operator package. Keep `stable-state.json` unchanged. The example uses 1.0.10. Require a compatible preview and review the steps before the separate update command. If the preview names an even earlier intermediate version, start there and repeat for each successor. Use a fresh backup path and switch controllers after each successful step.

```sh
next="$HOME/crawl/1.0.10"
CF_RELEASE_EVIDENCE="$next/evidence" \
node "$controller" check-update --home "$site" --package "$next/dist"
```

```sh
CF_RELEASE_EVIDENCE="$next/evidence" \
node "$next/dist/cf.mjs" update --home "$site" --archive "$archives/before-1.0.10.cfb"
```

Continue only after a successful update.

```sh
controller="$next/dist/cf.mjs"
export CF_PREDECESSOR_DIST="$next/dist"
export CF_PREDECESSOR_EVIDENCE="$next/evidence"
node "$controller" status --home "$site"
node "$controller" check-channel --home "$site" --source "$channel"
```

## Check a package before installing it

Use your current trusted controller. Keep the unpacked target in a separate private directory. `CF_RELEASE_PUBLIC_KEY` points to the independently obtained key, `CF_RELEASE_EVIDENCE` to the evidence of the target and `NEW_DIST` to its `dist` directory.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch \
node dist/cf.mjs check-update --home "$HOME/crawl/instance" --package "$NEW_DIST"
```

The controller checks local files and asks the installed service for its database and backup status. It never runs the target, downloads images, creates a backup or starts an update. `compatible` covers the signed upgrade path, the PostgreSQL image, the base services, disk space, the schema and open work. `unknown` and `blocked` return exit code 2. Follow `next` and check again.

Omit the predecessor variables and the policy for a manual update. With them, also require `matchesPolicy: true`. The default `manual` never matches. `patch` matches fixes within a minor version, `feature` matches new features in a higher minor version of the same major. An older package can report `notesStatus: unknown`. Confirm the downtime and the required steps yourself in that case. This local check cannot detect withdrawn releases.
