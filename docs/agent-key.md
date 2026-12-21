# Isolated agent credentials

A new [installation](installation.md#start-and-stop) runs without the agent service. The app uses shared provider encryption until you explicitly isolate OpenRouter. The worker can run approved, billable jobs as soon as it starts. Check schedules, maximum charges and budgets first.

## Switch the app

Select the exact permitted model IDs from the [platform catalogue](../packages/core/src/providers/agent-models.ts) in the OpenRouter setting. Save a positive monthly cap and run the existing connection test after every change. The agent list requires a readable key, a successful test of that version, remaining operator budget and at least one writable workspace with an eligible payer. Only the selected catalogue entries can open the model gateway. A key test cannot verify the vendor's current availability for each model or confirm that the optional worker is running. Each purchase still needs its own checks and authorization. Keep personal subscriptions out of this setting. [Local inference](external-agent.md) uses a separate path.

Back up the installation. Pause imports, agents and other OpenRouter jobs and let active jobs finish. Keep the API key available for re-entry. Run the matching source build from its root on the installation host.

```sh
dir="$HOME/crawl/instance"
node dist/cf.mjs stop --home "$dir"
node dist/cf.mjs agent-isolate --home "$dir" --confirm
node dist/cf.mjs start --home "$dir"
```

The controller derives `secrets/agent-key` from the installation UUID and signing secret. It sets `CF_AGENT_KEY_MODE=isolated` on the app and on the optional worker. Regular startup leaves the worker off. Re-enter the OpenRouter API key under Settings → Instance → Providers. Saving an empty key retains the old encrypted value. For a separate importer set `CF_AGENT_KEY_MODE=isolated` and replace only that entry. Check the app log for `provider_setting.unreadable` before proceeding.

## Provision the database login

After migrations through `agent_worker_role.sql`, have the cluster administrator review [the grants](../deploy/agent-role.sql). Run the shell block once on a fresh cluster. Enter the SQL in the resulting psql session. The script refuses an existing role. Review existing grants separately, including on upgrade. Generate an independent password of 32 random bytes as 64 lowercase hex characters with a password manager.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
cfpsql() {
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" \
    exec "$@" -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d crawl
}
cfpsql -T < deploy/agent-role.sql && cfpsql
```

```sql
SET password_encryption = 'scram-sha-256';
\password cf_agent
ALTER ROLE cf_agent LOGIN;
\q
```

Save that same password as a single line in `$dir/secrets/agent`. Keep both installation and secrets directories at mode 0700. Use a regular file readable by container UID 1000, like the other installation secrets (0444 within the protected directory). Never supply passwords as command arguments.

## Start and stop

Start only after checking credentials and authorizations. Check `agent.state` in the status output. A healthy process does not confirm provider access. Run the last command when you want to stop the service after jobs finish.

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

The [Compose profile](../deploy/templates/agent.yaml) runs `CF_TASK=agent` with the `cf_agent` login, read-only `agent` and `agent-key` secrets and its own outbound network. Keep the ordinary worker running for queue supervision and monthly rollover. This credential separation does not isolate customer code. Local development combines services in one process.

## Pay for a single run

In a self-hosted installation the operator pays the model provider directly. The operator must be an active owner with access to every site in the organization. The local wallet must still be in its unused initial state. This start never charges a wallet. A [single Cloud instruction](agent-cloud-offer.md) has its own approval and API. Connect model orders stay disabled.

Open the task and check the model, token rates, exchange rate and maximum EUR amount before selecting **Start now**. The offer is valid for five minutes for one manual start. Changes to the task, model, credentials or rates require a new offer. A schedule alone cannot authorize spending. Each call needs its own reservation within both the approved amount and operator limits.

Run costs reflect operator spend with no software markup or wallet posting. An ambiguous response keeps the reservations open. Check the original receipt with `agent-receipts` and close the pending operation with `reconcile-agent`. Do not start another run to resolve it.

## Rotation, updates and restore

- To rotate the password, stop the agent, verify that no sessions remain, repeat `\password cf_agent`, replace the file and start the agent explicitly. Changing a password leaves existing sessions active. Revoke retired API keys.
- Draining and stopping the agent leaves the app in isolated mode. Normal startup, updates and automatic recovery from an interrupted update do not start it. Use `ALTER ROLE cf_agent NOLOGIN` after stopping if retiring the service. Never substitute `worker` or `providers-key`.
- An isolated backup preserves the mode. Restore creates a disabled `cf_agent` role so that PostgreSQL can restore grants. After recovery, repeat the switch on the stopped installation to derive a fresh key. Have the administrator verify the role and reapply the reviewed grants from the script, including `CONNECT`, without running `CREATE ROLE`. Set a new password, enable login and re-enter the API key.
- Backups made before isolation lack this setting. On a previously hand-configured system, switch the controller to isolated mode and verify a new backup before relying on recovery. Do not start an older controller against an isolated installation.
