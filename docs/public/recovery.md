# Restore a backup

Use this page after a lost server, before a move or to undo a failed update. [Create and check backups](installation.md#back-up-and-update) first. To return to a point between two backups, see [Recover to a named database point](wal.md).

Backups help with mistakes, damaged data and failed updates. Losing the computer also loses its local backups. Use a second location on another device or copy archives there. Keep the recovery key separate.

Use `backup-export --directory DIR` before stopping the source or select a verified `.cfb` from the second location. [Export examples](installation.md#back-up-and-update) cover both installers. Use the original recovery key for `verify-backup` and `restore`. The recovered installation starts its own schedule after approval and has a new recovery key. Store it separately too.

## Return to the previous version

**Published images.** Try the same [update command](installation.md#update-published-images) first. If you need to go back, stop the installation and keep its volume. For `IMAGE` use the verified installer from before the update. Set `FILE` to the printed file name ending in `.cfb` without its directory and `ARCHIVE` to a new absolute file path in a private folder. Substitute your volume name for `crawlfoundry`. In Bash, copy the update backup out of the volume.

```sh
(umask 077 && set -C && docker run --rm --network none \
  --mount type=volume,source=crawlfoundry,target=/source,readonly \
  --entrypoint cat "$IMAGE" "/source/updates/$FILE" > "$ARCHIVE")
```

Continue only if the copy succeeded. Follow the Docker instructions below with the original recovery key and a new volume. Use the same source name for `--from`. Reconcile later changes, revocations and purchases before approving the restored copy.

Stop the updated installation with its matching package. Keep its directory and volumes for reconciliation. Switch to the **old package** for the three commands below. Set `ARCHIVE` to the verified `.cfb` created by `update --archive` before migration and use its original recovery key. After an [update from source](installation.md#update-from-source) the backup lies in the folder `backups` beside the installation, and the update printed the path of the old package. Run `restore` with it, so replace `dist/cf.mjs` with `.build/packages/ID/cf.mjs`. For the commands after that, `dist/cf.mjs` finds the old package by itself. Restore into a **new directory**. Never start the old app against the upgraded database. Changes made after the archive are absent from the restored copy. Review them before retiring the source with `resume --from`. Use either `crawler --enable` or `crawler --contact crawler@your-domain.example` with your own contact address.

## Restore into a new directory

Open orders, wallet reservations and paid agent runs can block a restore. Run `check-recovery` on the active source and reconcile what it names, for example with the [supplier receipts](invoice-check.md). Then take a new snapshot.

Stop the original instance and restore into a new directory. Prior sessions, grants and memberships remain disabled. Check `candidates` for the archived account ID, operator status and prior owner roles. Confirm later role changes, deletions, revocations and outstanding effects before using `--reconciled`. Include one `--receipt HASH` per later package erasure. Supply a fresh password from a private file.

In the usual single-person installation the operator also owns the selected organization. The controller checks both roles against the stopped source before retiring it.

**From source or with the signed package**

```sh
node dist/cf.mjs restore --home "$HOME/crawl/recovered" --archive "$ARCHIVE" --key "$RECOVERY_KEY" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs candidates --home "$HOME/crawl/recovered" --email "$OPERATOR_EMAIL"
node dist/cf.mjs resume --home "$HOME/crawl/recovered" --from "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

**With the Docker installer on the same computer**

Use the original installation’s [verified image reference](installation.md#install-published-images) for `IMAGE`. The help in preview 0.0.2 still shows directories. Here `--name` selects the new volume and `--from` the old, stopped volume. This example uses `crawlfoundry` as the source. Pick a fresh, unused name for `recovered`.

Set `ARCHIVE` and `RECOVERY_KEY` to the absolute paths of the existing files. `OPERATOR_EMAIL` is the operator’s sign-in address. Run these two commands in Bash and check the accounts and roles listed.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock --mount "type=bind,src=$ARCHIVE,dst=/backup.cfb,readonly" --mount "type=bind,src=$RECOVERY_KEY,dst=/recovery.key,readonly" "$IMAGE" restore --name recovered --archive /backup.cfb --key /recovery.key --origin http://127.0.0.1:3100 --mode caddy
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" candidates --name recovered --email "$OPERATOR_EMAIL"
```

**Only resume after reconciliation.** The `resume` command permanently retires the source. Set `ORG_ID` to the confirmed organization ID from `candidates` and `NEW_PASSWORD_FILE` to the path of a private single-line password file. Include the erasure receipts described above if needed.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" resume --name recovered --from crawlfoundry --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

A new epoch and a new password protect the recovered instance. Restore does not count as a fresh backup. Create and verify a new snapshot immediately. Reauthorize only the people and clients that still require access.

**Keep your analytics history.** If the backup includes [built-in analytics](installation.md#optional-website-analytics), the old tracking code stops accepting visits after the restore. Disconnecting the source removes its saved reports from Crawl Foundry. In Docker preview 0.0.2, leave the source paused if you need that history. Keep the backup and its key until you have verified both the previous reports and a new visit on the recovered installation.

**Reuse the original counter in 0.0.3 or later**

1. Ask the operator to enable [built-in analytics](installation.md#optional-website-analytics) on the recovered installation. In the Docker example, the new volume is `recovered`.
2. Open the website’s visitor view and choose **Fix**. Check the domain and choose **Reuse counter**. You need permission to manage measurement for this website.
3. Crawl Foundry checks the saved website ID and domain in Umami. If verification fails, keep the source connected and check the existing counter. Crawl Foundry won’t create another one.
4. Replace the old script on your website with the code shown. Keep the [consent controls](connect.md#set-up-the-script-and-consent) in place. Check your earlier reports and verify a new visit after consent.

After `resume`, public crawls, search suggestions and market data are off. For a standard self-hosted installation, run only the commands for the features you want, in this order.

**Docker preview 0.0.2.** Wait for the [automatic backup](installation.md#back-up-and-update) to finish before changing providers. After recovery it runs even if you have just verified a manual backup. Run the commands you need one at a time and check each result.

`providers` replaces all optional sources. Include any others you need and reconnect your market account in the app. For Cloud or Connect use the [matching profile](providers.md). Direct suggestions send terms, country and language to Google as you type. Check the switch under **Settings → Operator → System**.

**From source or a signed package**

```sh
dir="$HOME/crawl/recovered"
node dist/cf.mjs crawler --home "$dir" --enable
printf '{"external":true}' | node dist/cf.mjs providers --home "$dir"
node dist/cf.mjs autocomplete --home "$dir" --direct google-web
node dist/cf.mjs status --home "$dir"
```

**With the Docker installer**

Use the same `IMAGE` and target volume as for `resume`. If you want market data, set `PROVIDER_FILE` to the path of a private JSON file with all the sources you want to keep. For a standard installation with only your own market data account, use `{"external":true}`.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" crawler --name recovered --enable
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" providers --name recovered < "$PROVIDER_FILE"
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" autocomplete --name recovered --direct google-web
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name recovered
```

Pending codes are discarded on recovery. Confirm the Connect link again or set up your mail server, then request a new code. If you cannot sign in, follow [account recovery](account.md).

After `resume`, configure your own mail server again and select recipients for scheduled reports, even for passwordless SMTP. Recovery removes the old connection and scheduled recipient lists and marks pending messages as failed. Check the original delivery records before resending anything. Some messages may already have reached recipients after the snapshot.

A backup never contains the keys of the GitHub app. If the source used GitHub, [set it up again](repository-read.md#set-up-github-on-your-installation) on the recovered instance, connect the websites again and delete the old app on GitHub.

All shared schedules, for example audits, rankings, backlinks and reports, are paused after a restore. Nothing is bought on its own. Anyone who may edit a schedule switches it on again and becomes its author. Paid schedules also need permission to spend. If programs were allowed to use bought data, [tick the box again](providers.md#connected-programs).

## Different owners or multiple organizations

Before retiring the source, `--from` checks that every archived organization has a current owner whose local account is in the archive. If an owner registered later, restart the original installation and take a new backup. A definite refusal due to changed roles also allows the source to restart. If the handoff was interrupted, repeat `resume` with the same source and destination. Keep the retirement marker in place.

If someone else owns the organization, omit `--organization` from `resume`. This restores only the installation operator. Authorize each remaining organization separately, using its current owner’s email address. A password `reset` works only for an account already approved for sign-in. Retain the private record `recovery-roles.json` and its verification key `secrets/recovery-roles` in the recovered installation. The controller checks both files before approving another organization.

Choose the command for your installation. Set `OWNER_EMAIL` to the current owner’s email address and `OWNER_PASSWORD_FILE` to a private file containing the new password on a single line.

Use `--new-password` and private input only for the first approval of an account whose password is still disabled. For someone already approved, omit the flag and input. The password stays the same and the owner signs in again. Missing accounts, disputed ownership and organizations with active members cannot be assigned this way.

**From source or a signed package**

```sh
node dist/cf.mjs recover-organization --home "$HOME/crawl/recovered" --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

**With the Docker installer**

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" recover-organization --name recovered --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

## Release old Docker resources after a handoff

Wait for `resume --from` to succeed and verify the recovered installation. The source writes `retired` before the handoff completes. Compare both `instance.json` files with the target's `restored.json`. Its `source` and `target` must match the two distinct IDs. The source's `retired` must contain the target ID and the target's `approved` must contain its current `epoch`.

On the original Docker host, set `OLD_ID` to the source ID. Check that every listed container belongs to the source and has exited. Stop here if anything is active or unclear.

```sh
docker container ls --all --no-trunc --filter "label=com.docker.compose.project=$OLD_ID" --format '{{.ID}} {{.Names}} {{.State}}'
docker network ls --no-trunc --filter "label=com.docker.compose.project=$OLD_ID"
```

Keep the old containers if you need their logs. To release an empty network, use its full ID as `NET_ID`. Check `docker network inspect "$NET_ID"` for no endpoints, the source project label and a name matching `OLD_ID` plus `_` and the `com.docker.compose.network` label. Run `docker network rm "$NET_ID"` for that network only. To discard a stopped container and its logs, use `docker container rm "$CONTAINER_ID"` with its verified full ID. Leave the volumes, installation directories and markers in place. Never force removal or prune the host.

## Complete source loss

Keep the installation quarantined until the old source is retired and independent records account for external effects. An empty order list says nothing about activity since the backup. Cover the interval before the first known order as well. Never retry an uncertain dispatch.

For `resume`, replace `--from DIR` with `--source-lost --verified-operator ACCOUNT_ID`. For each organization selected during `resume` or `recover-organization`, add `--verified-owner ORGANIZATION_ID:ACCOUNT_ID`. Supply a separate `--recovery-review FILE` and `--reconciled` for each release.

Match the verified IDs with the archived accounts. Keep unconfirmed accounts and organizations locked. Retain each private UTF-8 JSON file (mode 0600) and its supporting records outside the installation.

If a pending restore lacks `fingerprint` in `restored.json`, restore the archive into a new directory with a compatible current controller. For an already approved legacy installation, verify the original archive independently before releasing additional organizations.

- Use a new UUID for `id` on each release. Copy `source`, `target`, `epoch` and `at` as `backupAt` from `restored.json`. Check the original archive's SHA-256 digest and enter it as `archiveSha256`. Current controllers compare it to `fingerprint`.
- `from`, `through` and `reviewedAt` are integer UTC Unix milliseconds. Start before the backup and cover at least the start of this quarantine. For subsequent organizations cover the period through resume. Confirm only after completing the review.
- `operator` is the independently verified account ID. For a selected organization set `organization` and `owner` to its ID and current owner's account ID. Without an organization release set both to `null`.
- `rolesAndRevocations`, `callsAndReceipts`, `paymentsAndReservations`, `approvalsAndPublications` and `erasures` each hold a SHA-256 digest of the reviewed evidence in 64 lowercase hexadecimal characters. Document verified periods without activity too.
- Every new review also needs `erasureReceiptsSha256`, the SHA-256 digest of the complete erasure receipt list for this recovery. Keep the independent evidence digest in `erasures`.
- Set `sourceRetired` and `reconciled` to `true` only after review. The controller checks scope and timing. The operator is responsible for verifying the origin and completeness of the records.

### Erasure receipts for a lost source

Review all erasures to replay across the installation from the backup point through permanent source retirement. Keep the full list independently of the destination. Each line contains exactly one 64-character lowercase hexadecimal receipt followed by LF, including the final line. Omit whitespace, blank lines, BOM and CR. Sort in ASCII order and remove duplicates. The limit is 16,384 distinct receipts (1,064,960 bytes). Above this limit keep the destination quarantined. Never split the list across approvals.

On Linux, build a private file from the verified receipt lines and copy the first 64 hexadecimal characters of the output into `erasureReceiptsSha256`.

```sh
umask 077
LC_ALL=C sort -u receipts.txt > receipts.lf && sha256sum receipts.lf
```

For a verified empty list use a zero-byte file and explicitly enter `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`. Keep the destination quarantined if evidence is missing.

On `resume`, pass one `--receipt-file receipts.lf` (mode 0600) or repeat `--receipt HASH` for each receipt. Never mix the options. You may omit the file for an empty list. On retry, individual receipts supplement this epoch's entries in `erasure-replay.json`. A file must always be complete. When the local copy is complete, no further receipt arguments are needed. Reuse the same list digest on retries and subsequent organization releases. The database processes all batches and the approval in one transaction. Recorded receipts count even if there is nothing left to erase.

Previously released legacy installations retain their approval. For additional organizations, independently verify the original list again and include its digest in the new review. `recover-organization` only reads the database receipts. Missing entries keep that organization locked. Reconcile any discrepancy before restoring again.
