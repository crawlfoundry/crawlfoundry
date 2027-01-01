# Run agents with their own key

A new installation runs without the agent service. The app reads the model key with the shared provider encryption until you separate it. The steps below give the agent service its own encryption key and its own database login. Once it runs, it can execute approved, billable jobs. Check schedules, maximum amounts and budgets first.

## When a start fails

Open a task in the plan to see its numbered address. You can bookmark it. Use Back to close the task beside the list.

If you manage the website, **Change limit** shows its current monthly limit for agents. A blank field means no limit. Zero leaves no budget. Only the operator sees details of problems with the provider account.

Connect checks for a missing receipt automatically. For a direct purchase, [match the original invoice](invoice-check.md). There is no deadline after which a missing receipt proves that the provider declined the call.

The Action Center names the reason, who can fix it and the button that leads there. If only the operator can fix it, you see that instead of a button. Check the reason for the selected agent and the last scheduled attempt for the website. A full service can still accept a request. Unclaimed manual requests close when approval expires. After a refusal, check the reason and confirm a fresh preview to try again.

Weekly totals separate charges from reservations. A confirmed rejection before processing costs nothing for that call. Earlier work can still cost money. If acceptance is uncertain, the reservation stays open. The operator receives the run ID and should check the invoice before settling it. Never repeat a call to find out whether it was charged.

## Models on Connect and Cloud

The operator checks the provider’s public list once a day without a paid trial. Connect gets the models, prices and date from the relay. Older relays keep the previous selection. The list alone does not enable purchases. If you cannot see the service key status, the Action Center shows “Availability unknown”. This does not mean the key is missing.

The recommendation follows the newest offered version in the recommended series. Automatic selection respects your limits and skips models that store data. To use one of those models, allow storage and select it explicitly. A fixed choice stays in place. If it is no longer available, choose another model yourself.

The preview confirms the model version, rates, operators, storage, exchange rate and maximum in euros. If any of these change before the start, confirm a new preview. Changes to other models leave your approval intact. A running order keeps its agreed price while the seller still has it on record. If that price expires, the order stops. You never pay more than the approved maximum.

## Separate the key

Set up OpenRouter under **Settings** → **Operator** → **Providers**. Enter your key and monthly limit. Crawl Foundry checks a new key for free before saving it. The models for visibility checks have no effect on your agents. Use [your own computer or server](external-agent.md) for personal subscriptions.

When you save the account, Crawl Foundry fetches the public OpenRouter model list at no charge and updates it daily. If a refresh fails, the last good list stays in place. The next attempt follows within an hour. Until the first list arrives, the Action Center says that the list of AI models is still loading. Setup shows what is blocking your team and how to proceed.

**Automatic** chooses a suitable model from a familiar maker without input storage for each task. Under **Models of the agents** you can pin a model without storage for each task. A model pinned to an individual agent takes precedence. New releases replace older ones in the same series. If your model is marked as superseded, you decide when to switch.

**Choose models yourself** also offers other makers. For models with storage, you see who keeps the input and the known duration before choosing. For Claude Opus 5.6 this is up to 30 days. Ticking the model gives consent for that model. Then pin it to an agent. If storage is blocked, the operator can enable it for all teams in the same window. Each team still has to consent.

To change a single agent, open **Agents** in the Action Center and click its model. The window shows **Auto**, the successor of its model and every other model with the approximate price per run. If a model stores input, saving the choice gives consent for that model only. The other agents keep their setting. If your team uses a fixed list of models, the model is added to it. This works the same with Connect and in the Cloud.

A sharp price increase pauses new orders for that model. Each run keeps its agreed maximum and recorded price. The account’s monthly limit still applies.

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

For Cloud sales, use `model-account` after testing the new key, record the agreement and run `open-sales` before `agent-start` (`close-sales` stops new sales).

The service remembers the number of simultaneous runs you set with `agent-start --slots 4` (1 to 8, default 2). Organizations take turns. Manual starts take priority until a scheduled run has waited five minutes. It then joins the same group in order of request time. While another organization waits, yours can use up to half the slots rounded down, with a minimum of one.

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

Check `agent.state` in the status output. A healthy process does not prove access to the model provider. The regular worker must keep running, because it supervises the queue and the monthly limits. Run `agent-stop` once jobs have finished.

## What your agents can read

Agents running in Crawl Foundry can also look up saved data for the website in their assignment. For example, a watcher can check audit findings and a content maker can read an existing brief. The available views depend on the agent’s role and the features you have enabled. Purchased figures need the same sharing permission as for MCP.

These lookups cannot change or delete data, buy anything or export files. The model cost includes the additional tool descriptions. If a lookup is unavailable, the agent can continue with its usual tools. Connect runs, runs on your own computer and single instructions in the cloud are unchanged.

### File changes for review

Where agent runs are enabled in Cloud, with Connect or on your own installation, an agent assigned to carry out a task can read eligible files in the website’s connected GitHub project and propose one change. The project must allow proposals. Without suitable files or a connection, the agent can still write instructions.

The model sees the selected file contents. Reading and proposing are free. The extra model input counts towards the approved run limit. The agent does not run or test the changes. Review the proposal marked **not tested** before you approve it. People still decide whether to open a pull request and merge it.

## Pay for a run

If the provider is busy and confirms that the call was free, the agent can try once more within the same run and budget. If you miss a start confirmation, send the same request with the same key. After a refusal or expiry, review a fresh offer.

Only the operator can see details about provider access, credit, limits and exchange rates. Connections also hide personal spending limits. The operator gets at most one email per refusal reason per UTC day. An unclear charge gets a separate email for each affected run.

In a self-hosted installation the operator pays the model provider directly. The operator must be an active owner of the organization with access to all its websites, and the local balance must be unused. Crawl Foundry adds no charge and never touches the balance.

Open a task and check model, token prices, exchange rate and maximum amount before you select **Start now**. The offer is valid for five minutes and for one start. A changed task, model, key or price needs a new offer. If the provider's answer is unclear, the amount stays reserved. [Check it with the original receipt](invoice-check.md) instead of starting again.

Agents start on a schedule only after the operator has confirmed it once. In the Action Center, **Agents** → **Schedule of the agents** shows the pace, the payer and the sum of the monthly limits. Check them and choose **Confirm schedule**. Through the API, `GET /api/v1/organizations/{org}/agents/schedule` returns the same state. Confirm exactly this state with `PUT` and `{"active":true,"revision":0,"stamp":"…"}`. Each planned time is then a run of its own with its own maximum. A faster pace, a higher limit or another payer needs a new confirmation. Of several missed times at most one is made up. **Turn schedule off** or `{"active":false,"revision":1}` ends it.

**Stop run** on the page of the task or `POST /api/v1/workspaces/{workspace}/tasks/{task}/stop` ends a run. A model call already sent is still paid, no further calls follow.

## Password change, updates and restore

- Password change. Stop the agent service, repeat `\password cf_agent`, replace the file and start the service again. Existing sessions keep running after a password change, so check that none is left.
- Update. An update grants the role the rights of the new version itself. It does not start the agent service. Start it again with `agent-start`.
- Restore. A backup made after the switch keeps the separation. The restored role has no login and no right to connect. Stop the installation, repeat `agent-isolate`, start it, run the `GRANT` commands from `deploy/agent-role.sql` without `CREATE ROLE`, set a new password, enable the login and enter the API key again.
- Retire. After `agent-stop` run `ALTER ROLE cf_agent NOLOGIN`. The app keeps its separate key. Never mount the files `worker` or `providers-key` as a replacement and never start an older controller for this installation.
