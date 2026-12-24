# Recover to a named database point on Linux

This optional operator workflow supplements [verified encrypted backups](installation.md#back-up-and-update). It needs the matching controller, a local Linux amd64 Docker engine and the packaged PostgreSQL image. It covers the installation database and the internal analytics database when configured.

## Prepare independent storage

The physical base, transaction log (WAL) and web assets are plaintext inside the filesystem. Use an independently protected, encrypted volume outside the installation. Verify its mount and free space before starting. The CLI checks directory ownership and access, but cannot verify encryption, replication or location. Keep a second copy in another failure domain. Keep the existing private recovery key on separate storage. Use a new vault path under an existing directory owned by the operator with mode 0700. Use a filesystem that supports Linux permissions and durable file and directory sync.

Run the commands as the installation operator. Replace the sample paths. The first command makes a new base and returns an initial point. Record point names and times outside the host.

```sh
home="$HOME/crawl/instance"
vault=/srv/crawl-encrypted/series-01
key=/srv/recovery/instance.key
node dist/cf.mjs wal-start --home "$home" --vault "$vault" --key "$key" --confirm
node dist/cf.mjs wal-point --home "$home" --vault "$vault" --key "$key"
node dist/cf.mjs wal-status --home "$home" --vault "$vault" --key "$key"
```

The receiver streams continuously. The operator must arrange recurring `wal-point` calls and alert on missed calls, any nonzero result and low space. To target five minutes between verified points, allow time for archiving and transport. A one-minute cadence is a starting point for measurement. `wal-point` verifies the latest interval before adding a new one. `wal-status` also verifies all earlier WAL intervals and exits with code 2 for a future point or one over five minutes old. Test the latest point on independent storage. A healthy local stream alone proves no remote recovery window.

Each point closes a 16 MiB segment, stored compressed. A point can cover up to 2,048 consecutive segments. Reserve room for a verification copy of the database as well. Rotate the whole series before an update or a change to the installation profile, and after an interrupted stream. Never remove individual segments. Stop the receiver before stopping the source.

```sh
node dist/cf.mjs wal-stop --home "$home" --vault "$vault" --key "$key" --confirm
```

An active receiver blocks manual and automatic updates. Keep the installation directory available. It records the receiver before the first database copy. Even if that copy is interrupted or the external volume goes offline, you can stop the receiver with the original vault path. A full installation stop ends capture too. Start a new series after restarting the source.

## Export without the original host

Keep the matching controller and image available offline. Set `point` to an externally recorded name and `archive` to a new file outside the vault and the key directory. The controller checks the base, assets and WAL, replays a private copy without a network to the selected point and verifies the encrypted file before publishing it. Existing files are preserved.

```sh
node dist/cf.mjs wal-export --vault "$vault" --key "$key" --point "$point" --archive "$archive"
```

Docker needs space for a full working copy of the database. The vault must be writable and have room for a decrypted copy of the archive during verification. If the host stops during replay, repeat the export with the same vault path. The controller cleans up the previous replay of this series. If the output file already exists, check it with `verify-backup` or choose a new file name.

A point may include unsettled payments or outstanding supplier calls. In that case the export stops before publishing the archive. Reconcile the operation on the source and record a new point. If the source is lost, use the last verified usable state and reconcile the entire interval up to the outage.

Follow the normal [restore and reconciliation procedure](recovery.md). Verify the backup on another database. Reconcile later payments, deliveries, changes in access and deletions independently before resuming. Missing evidence keeps the affected operations blocked. A new point or export does not refresh the installation's verified backup timestamp.
