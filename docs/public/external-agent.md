# Run agents on your computer or server

Do you already work with Claude Code, Codex or Gemini CLI? The easiest way is to [connect the program](mcp-actions.md) and say "Work through my tasks". The two ways on this page need no open program.

Connect a computer with your own AI account, or let a model on your own hardware write proposals. In both cases you approve every result and Crawl Foundry charges nothing.

## Use your own AI account on your computer

Managers can connect one computer per organization in the Action Center. A Docker package runs Claude Code, Codex or Gemini CLI there. The agent keeps its roles, tools and approvals. Your provider bills your account.

The package needs a current Docker Desktop or, on Linux, Docker Engine with Compose. Docker Desktop requires a paid plan in larger companies. The package has no access to your files, your home folder or Docker itself.

1. Choose your program in the Action Center and click **Connect computer**. To use your subscription for your own schedules, check **Allow scheduled runs even when I’m away**. It starts unchecked. Copy the command shown. The code in it works once and for 15 minutes.
2. Paste the command into a terminal. The package connects, loads the program from its provider and checks its checksum.
3. Choose how to sign in to Claude Code or Codex. You can use your Claude or ChatGPT subscription. Follow the provider’s instructions. You can also use an API key. Gemini CLI requires an API key. Your sign-in stays on your computer.

Each person uses their own subscription. Your computer uses yours only for tasks where you gave the last instruction. Without further instructions, the original requester counts. Your schedules also need the checkbox. You can still start work manually. To withdraw permission, disconnect the computer and reconnect with the box unchecked. Schedules using API keys work as before.

Usage counts towards your subscription. Work pauses if you reach your limit. Crawl Foundry never switches to credit automatically.

Select **Your computer** as the place of work. The Action Center then shows the program, its version, the sign-in and when the computer last reported. Work pauses while the computer is off. An agent with a fixed model starts only when the program on your computer offers that model. Choose automatic otherwise. Your computer sends tasks and measurements to your AI provider. Depending on the task, the model can also receive the confirmed company profile, goals, up to eight note titles and results retrieved by its tools. Before connecting, check which information your agreement allows you to share.

In Cloud, choose **Start now** to run a task on your computer. Crawl Foundry does not reserve or deduct any credit. Your AI provider’s rates still apply.

When you connect a repository to the website, a maker can read files for an assigned task and propose a change for your approval. Your AI provider receives the files the maker reads. Your computer gets no access to the repository.

Copy the command for updating or signing in again from the Action Center. It includes the package address set by your operator in `CF_COMPUTER_PACKAGE`.

If you paired the computer, changing or resetting your password or having your account blocked disconnects it. Pair it again to resume work. Ending just one other session keeps the computer connected.

To permanently remove the local sign-in and the computer package’s stored data, disconnect the computer first. Then run `docker compose -p crawlfoundry-computer down --volumes` on that computer.

Disconnecting the computer in the Action Center revokes the device key immediately.

### Operate it on your installation

The [agent service](agent-key.md) must run. It reads tasks and executes every tool. The web server passes messages on. The signed installer sets `CF_COMPUTER_PACKAGE` for both services. Without a package address the app hides this option.

Subscriptions are enabled by default. Check your provider’s terms. Only `CF_COMPUTER_SUBSCRIPTION=0` disables subscriptions. Set it for both services and recreate them. If you use the installer, pass the setting on each invocation.

A restored installation accepts no earlier device key. Connect the computer again.

## Use a model on your own hardware

A small client takes one open task of a website, asks your model for an instruction and submits it for approval. The model sees the domain, the task with your instructions and the confirmed company profile. Goals, notes and documents stay in Crawl Foundry. The client has no tools and no access to files, and it can neither approve nor publish.

You need Node 24 and a model server of your own that accepts OpenAI-compatible chat completions. Subscriptions and hosted model gateways are not permitted here. The setup uses the API with a signed-in session. Read `GET /api/v1/dashboard` first and send `identity.session` as `X-Crawl-Session` and the matching `accessRevision` as `X-Crawl-Access` with every call.

### Prepare agent and key

1. Place of work. Read `environment.revision` from `GET /api/v1/organizations/{org}/agents`. Send it with `PUT /api/v1/organizations/{org}/agent-environment` and `{"kind":"own_computer","revision":0}`, or `own_server` for a server. In the Action Center these are **Your computer** and **Your server**. The choice applies to all agents of the organization and voids earlier assignments.
2. Agent. Create an agent with `POST /api/v1/organizations/{org}/agents`, or change an existing one with `PATCH …/agents/{agentId}`. For a fixed model, enter the exact ID your server uses. A strategist set to **Auto** uses the local model you configured for the client when the task has no model assigned. This also works on a schedule. Auto skips models listed as storing input.

   ```json
   {
     "agentId": "df10a609-2389-47a2-8613-c1c5f8c13e4e",
     "type": "strategist",
     "workspaceId": null,
     "name": null,
     "instructions": "",
     "workTypes": [],
     "pace": "daily",
     "state": "active",
     "budgetCents": 0,
     "model": {
       "policy": "fixed",
       "fixedModel": { "provider": "crawlfoundry", "model": "local/writer" }
     }
   }
   ```

3. Key. The owner sends `POST /api/v1/workspaces/{workspace}/proposers` with a new UUID as `requestId`, a name as `client`, the `domain` and `"confirmed": true`. The `token` in the answer is shown once and lasts one hour, or 1 to 720 hours with `hours`. It cannot be extended. Keep the `grantId` for withdrawing it. Every machine needs a key of its own.

### Start the client

The client is part of your release. [Check the package](update-policy.md) and copy only `Dockerfile`, `LICENSE` and `main.mjs` from `updates/VERSION/dist/external-agent` in the installation directory to an empty folder. Compare the SHA-256 sums with the checked originals and repeat this after every update. Set these variables and take `CF_AGENT_KEY` from a secret store.

```dotenv
CF_AGENT_MCP=https://crawl.example/mcp
CF_AGENT_CLIENT=office-agent
CF_AGENT_WORKSPACE=692680a7-6bd7-41aa-b9d8-38d4c814045e
CF_AGENT_DOMAIN=garden.example
CF_AGENT_ENVIRONMENT=own_computer
CF_AGENT_MODEL=local/writer
CF_AGENT_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions
CF_AGENT_CONSENT=self-hosted-inference-and-proposals
```

`node --permission main.mjs` works on one task. With `--watch` the client asks again every 30 seconds. The model server must return the requested ID in `model`, otherwise nothing is submitted. Use HTTPS except on the same machine.

| Variable                            | Purpose                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CF_AGENT_MODEL_TOKEN`              | Access key of your model server                                                                                                                  |
| `CF_AGENT_MODEL_FORMAT=json_schema` | Helps small models to answer in the right format, if the server supports it                                                                      |
| `CF_AGENT_ID`                       | Takes only tasks of this agent                                                                                                                   |
| `CF_AGENT_RUNS`                     | Tasks per start, 1 to 50, default 1                                                                                                              |
| `CF_AGENT_HOURS`                    | Running time with `--watch`, 1 to 590 hours, default 1. From 2 hours on up to 5,000 tasks, and the client waits through an outage of the server. |
| `CF_AGENT_TIMEOUT_MS`               | Time per task, 1,000 to 120,000, default 60,000                                                                                                  |
| `CF_AGENT_LOCAL_SLOT`               | Clients on this machine with the same name work one after the other                                                                              |

### Run it in a container

Build the image with `docker build -t cf-external-agent .` in the copied folder. Save the variables in `/etc/crawlfoundry/writer.env` with `CF_AGENT_ENVIRONMENT=own_server` and an HTTPS address for the model, and pass the two keys from the environment. Inside a container `127.0.0.1` means the container itself.

```sh
docker run --rm --name cf-writer --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --cpus=1 --memory=256m --pids-limit=64 \
  --mount type=bind,source=/etc/crawlfoundry/ca.pem,target=/run/cf-ca.crt,readonly \
  --env NODE_EXTRA_CA_CERTS=/run/cf-ca.crt \
  --env-file /etc/crawlfoundry/writer.env --env CF_AGENT_KEY --env CF_AGENT_MODEL_TOKEN \
  cf-external-agent
```

Leave out the lines with `--mount` and `NODE_EXTRA_CA_CERTS` if your certificates are publicly trusted. For a private authority the file contains only its public certificates. Stop the client with `docker stop --timeout 15 cf-writer`. `"released":true` confirms that the task was handed back.

### Assign a task to one client

Without an assignment every matching client may take an open task. To choose one, read `GET /api/v1/workspaces/{workspace}/tasks/{task}/assignment` and send your choice with `POST` to the same address.

```json
{
  "key": "00000000-0000-4000-8000-000000000001",
  "revision": 18,
  "briefVersion": 0,
  "environmentRevision": 2,
  "agentId": "7eb945bc-a7c8-4086-a7db-a6bb534e2ea7",
  "agentRevision": 1,
  "model": "local/writer",
  "grantId": "df7b356f-f318-4315-921d-98fbc7b89aaf",
  "text": "Draft a new title for the garden guide."
}
```

`key` is a new UUID. The other values are in the answer, the clients under `devices`. The task needs a goal or an instruction in `text`. `"current": false` marks an assignment that no longer applies because the task, the agent or the place of work has changed. To withdraw it, send `agentId` and `model` as `null`. A task already sent to a model cannot be recalled.

### Correct problems

- `pickup_failed`: check the connection, the certificate, the client name, the website and the place of work, and with `GET /api/v1/workspaces/{workspace}/proposers` whether the key is still valid.
- Key expired: issue a new one, reload the task and assign it to the new `grantId`. An old `revision` is refused with 409.
- `slot_busy`: another client on this machine is working. `slot_unavailable`: the lock could not be created.
- `same`: the task is already being worked on.
- `unconfirmed`: the proposal may have arrived. Look at the task before you start again.
- `"released":false`: the hand-back is not confirmed. An abandoned task is free again after 30 minutes at the latest.

The client asks a model once per version of a task, even after a restart. If the model has already started, the task needs a new instruction. Withdraw a key with `POST /api/v1/workspaces/{workspace}/proposers/revoke` and `{"grantId":"…"}`. To end reading as well, the owner sends the same ID as `{"id":"…"}` to `POST /api/v1/workspaces/{workspace}/settings/readers/revoke`.
