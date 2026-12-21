# Running Connect on self-hosted installations

[Deutsch](de/connect-deployment.md) · [Profile, approval and receipts](connect.md)

Connect is off by default. This procedure covers manually approved national keyword metrics across two separate installations. Setup alone cannot authorize a purchase. Before activation, review the written agreement, supplier accounts, access, payment receipts, refunds and the reconciliation procedure for uncertain outcomes. Both sides need independent approval.

## Configuration

**The first selection is permanent.** Confirming with `--confirm` binds the database to the local side (`connect-local`) or the relay (`connect-cloud`). Stop any running agent first. You cannot switch sides or return to a direct account. The installer sets `CF_SERVICE_MODE` for the services. Each service refuses access if its mode or installation epoch differs from the database.

1. Set up each installation with its own HTTPS origin, epoch and database. Use the installer matching that version. Here `DIR` is the directory containing `instance.json`. Keep PostgreSQL running. Finish or reconcile open market and keyword orders first.
2. Remove saved direct market credentials on both sides. Connect takes the market service slot. Omit `external`, `google` and `marketSupplier`. Independent autocomplete and a local market library can remain selected. The command replaces the entire selection.
3. Put the appropriate [profile](connect.md#installation) for each side in `DIR/connect.json` as UTF-8 JSON with mode 0600. Protect the installation and secrets directories with mode 0700. Use only a local profile with the verified public relay key on the local installation. Give the dedicated supplier account only to the relay.
4. Create a separate private selection file for each installation. The local selection below uses placeholders.

```json
{
  "connect": {
    "side": "local",
    "id": "PROFILE-UUID",
    "organizationId": "LOCAL-ORGANIZATION-UUID"
  }
}
```

On the relay, set `side` to `cloud` and use the relay profile ID. Its `organizationId` must match the Cloud profile's `payer`. Run the following commands on each installation using its own selection.

```sh
node cf.mjs providers --home DIR --confirm < SELECTION.json
node cf.mjs status --home DIR
```

The local app and its dedicated market worker receive the same profile at `/run/secrets/connect`. Only the app receives the Cloud relay profile. The installer sets `CF_CONNECT_PROFILE` and stages a copy under `DIR/secrets`. Each side requires outbound HTTPS to its respective peer. The container network alone does not restrict destination hosts. If the local market worker fails its health check, correct the fault and retry with `node cf.mjs start --home DIR`. The app cannot fall back to a direct account.

Protect the source file `DIR/connect.json` separately. The running service uses the staged copy. Only then complete [pairing and funding](connect.md#approval-and-funding). Service health cannot establish payment.

## Changes, shutdown and recovery

Disabling disconnects the profile. The database and the backup retain the original side. A restored installation starts disconnected. Market purchases and direct credentials stay blocked. After reconciliation, configure a new profile for the same side.

Stop accepting new orders. If a response is missing, reconcile the receipt by operation ID. Never submit another purchase to obtain proof. Revoke the grants on both sides and reconcile outstanding work. The installer checks for open orders and sales immediately before and after stopping services. An active grant prevents switching the bound profile.

```sh
node cf.mjs providers --home DIR --disable
node cf.mjs status --home DIR
```

This also disables the other optional data sources. To retain them, submit a complete selection without Connect instead. Disabling removes the staged copy. The source profile and ledger entries remain.

Before updating, check pending operations, reservations and the validity of the staged profile. Changes to the service definition or the staged profile block updates. After restoring to a new epoch, complete recovery and payment reconciliation first. Configure new profiles bound to that epoch and obtain new approvals. Back up keys separately from the database.
