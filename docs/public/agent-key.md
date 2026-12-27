# Run agents with their own key

A new installation runs without the agent service. The app reads the model key with the shared provider encryption until you separate it. The steps below give the agent service its own encryption key and its own database login. Once it runs, it can execute approved, billable jobs. Check schedules, maximum amounts and budgets first.

## Separate the key

Under **Settings** → **Operator** → **Providers** the OpenRouter entry needs a key, the permitted models, a monthly limit and a successful connection test. Test again after every change. The test does not prove that each model is available at the moment. Personal subscriptions do not belong here. For your own models or your own AI account use [your own computer or server](external-agent.md).

Crawl Foundry reads the public model list of OpenRouter every day. A new model reaches your agents only after a short test with an invented website. Under **Models of the agents** on the same page choose **Test models**, check the models and the maximum amount and confirm. The test runs once, OpenRouter bills it directly, and all tests of a month cost at most 1 EUR. Models that pass replace older ones of the same series. Until the first test the built-in models apply.

Below that, **Strategist**, **Watcher**, **Creation** and **Reviewer** are each set to **Always use the latest**. If you choose a model, all agents with this task use it unless they have one of their own. Crawl Foundry never picks a model that stores input by itself. This includes Claude Opus 5.6, whose input Anthropic keeps for 30 days.

Back up the installation, pause imports and agents and let running jobs finish. Keep the API key at hand. Run the commands on the installation host from the matching source.

```sh
dir="$HOME/crawl/instance"
node dist/cf.mjs stop --home "$dir"
node dist/cf.mjs agent-isolate --home "$dir" --confirm
node dist/cf.mjs start --home "$dir"
```

Then enter the OpenRouter key again under **Settings** → **Operator** → **Providers**. Saving without a key keeps the old encrypted value, which the app can no longer read. Look for `provider_setting.unreadable` in the app log before you continue. If you import the key from a file, set `CF_AGENT_KEY_MODE=isolated` for the import.

## Create the database login

Do this once per installation and only after `agent-isolate`. If the role exists earlier, every backup fails with `PostgreSQL backup or restore failed`. Generate a password of 32 random bytes as 64 lowercase hex characters in a password manager. Review `deploy/agent-role.sql` and run the block as administrator.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
cfpsql() {
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" \
    exec "$@" -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d crawl
}
cfpsql -T < deploy/agent-role.sql && cfpsql
```

Enter these commands in the session that opens.

```sql
SET password_encryption = 'scram-sha-256';
\password cf_agent
ALTER ROLE cf_agent LOGIN;
\q
```

Save the same password as a single line in `$dir/secrets/agent`. Keep the installation directory and `secrets` at mode 0700 and the file at 0444, so that user ID 1000 in the container can read it. Never pass a password as a command argument.

## Start and stop

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

Check `agent.state` in the status output. A healthy process does not prove access to the model provider. The regular worker must keep running, because it supervises the queue and the monthly limits. Run `agent-stop` once jobs have finished.

## Pay for a run

In a self-hosted installation the operator pays the model provider directly. The operator must be an active owner of the organization with access to all its websites, and the local balance must be unused. Crawl Foundry adds no charge and never touches the balance.

Open a task and check model, token prices, exchange rate and maximum amount before you select **Start now**. The offer is valid for five minutes and for one start. A changed task, model, key or price needs a new offer. If the provider's answer is unclear, the amount stays reserved. [Check it with the original receipt](invoice-check.md) instead of starting again.

Agents start on a schedule only after the operator has confirmed it once. In the Action Center, **Agents** → **Schedule of the agents** shows the pace, the payer and the sum of the monthly limits. Check them and choose **Confirm schedule**. Through the API, `GET /api/v1/organizations/{org}/agents/schedule` returns the same state. Confirm exactly this state with `PUT` and `{"active":true,"revision":0,"stamp":"…"}`. Each planned time is then a run of its own with its own maximum. A faster pace, a higher limit or another payer needs a new confirmation. Of several missed times at most one is made up. **Turn schedule off** or `{"active":false,"revision":1}` ends it.

**Stop run** on the page of the task or `POST /api/v1/workspaces/{workspace}/tasks/{task}/stop` ends a run. A model call already sent is still paid, no further calls follow.

## Password change, updates and restore

- Password change. Stop the agent service, repeat `\password cf_agent`, replace the file and start the service again. Existing sessions keep running after a password change, so check that none is left.
- Update. An update grants the role the rights of the new version itself. It does not start the agent service. Start it again with `agent-start`.
- Restore. A backup made after the switch keeps the separation. The restored role has no login and no right to connect. Stop the installation, repeat `agent-isolate`, start it, run the `GRANT` commands from `deploy/agent-role.sql` without `CREATE ROLE`, set a new password, enable the login and enter the API key again.
- Retire. After `agent-stop` run `ALTER ROLE cf_agent NOLOGIN`. The app keeps its separate key. Never mount the files `worker` or `providers-key` as a replacement and never start an older controller for this installation.
