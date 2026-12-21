# Run a model on your computer or server

[Deutsch](de/externer-agent.md) · [Action Center architecture](adr/0012-action-center-execution.md)

The outbound client takes one open website task, asks your own model for an instruction, submits it for human review and releases the task. The model sees the domain and brief summary, including user instructions. It has no tools, shell, repository access or power to approve, publish or spend. Crawl Foundry charges zero cents for this path. Use only a self-hosted, unmetered chat completions endpoint. The client cannot verify your hosting costs.

## Authorize one website

1. Configure an active strategist. Select **Your computer** (`own_computer`) or **Your server** (`own_server`) for the organization. The setting applies to all its agents. In an authorized session, the equivalent request is `PUT /api/v1/organizations/{org}/agent-environment` with the selected `kind` and current `revision`.
2. After choosing the environment, the owner issues a fresh proposer key with `POST /api/v1/workspaces/{workspace}/proposers`. Use the interactive session, its `X-Crawl-Session` and current `X-Crawl-Access`. Send a new request UUID, the exact workspace domain and a distinct client name as in the example below. An ordinary reader key cannot take work.
3. Keep the returned `token` on the selected machine. It is shown once and lasts at most one hour. Retain the `grantId` for revocation. Never pass a browser cookie, server key, database URL or worker credential to the client.

```json
{
  "requestId": "8606b218-6974-49e1-bb87-a8297280946f",
  "client": "office-agent",
  "domain": "garden.example",
  "confirmed": true
}
```

## Assign a task to one agent and device

A manager can use an interactive session to send `POST /api/v1/workspaces/{workspace}/tasks/{package}/assignment`. Use the current values for this task and a new UUID for `key`. Include the first instruction in the assignment so another waiting client cannot pick it up between two writes.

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

- Read `revision` and `briefVersion` from `GET /api/v1/workspaces/{workspace}/tasks/{package}`. The first brief starts from zero. You can omit `text` if a goal or user instruction exists.
- Read `environment.revision` and the selected active agent's `revision` from `GET /api/v1/organizations/{org}/agents`. Use the exact fixed model or choose the local model for an agent with automatic selection. Set the same `CF_AGENT_MODEL` on the client.
- Choose an active `grantId` from `GET /api/v1/workspaces/{workspace}/proposers`. Only the corresponding key can pick up this version. Assignment starts no process. A running client in watch mode can pick it up immediately.

The response includes the new `briefVersion` and status `assigned` or `withdrawn`. An identical retry in the same session returns `same`. On conflict (409), refresh the task and settings before deciding again. A new brief, changed agent or environment requires a new assignment.

To withdraw, send only a new `key`, the three current version fields, `"agentId": null` and `"model": null` to the same endpoint. This invalidates an active claim or a pending proposal and blocks fallback to the default strategist. It cannot undo approval or retract data already sent to a model. Revoke the device key separately to stop other tasks.

## Prepare the client

Set the exact local model ID on the assigned agent before pickup. An authorized manager can send the full current settings and revision to `PATCH /api/v1/organizations/{org}/agents/{agentId}`. For the example below, use `{"policy":"fixed","fixedModel":{"provider":"crawlfoundry","model":"local/chat:8b"}}` in the `model` field. The provider identifies the client protocol. It grants no platform key. An automatic policy requires an explicit assignment in the current brief. The target agent, provider and model must agree with any fixed choice. Personal connections are ineligible.

Both `task_pull` and `task_claim` check the binding. For a manual claim on a bound task, include the exact `provider` and `model` in the request. A change to the agent, assignment, brief or environment invalidates a pending answer. Release the claim and review the new task before trying again. An automatic run records its single `local.inference` event before asking the model.

Run `node tools/package-external-agent.mjs` from the installed checkout. Copy the contents of `apps/external-agent/dist` to the machine. Only Node 24 is needed to run the bundled `main.mjs`.

Use a licensed model on your own endpoint with a different origin from MCP. The response must echo the requested ID in its top-level `model` field. A missing or different ID blocks submission. The client also rejects known hosted model gateways. Never supply a subscription token, vendor CLI session, browser cookie or shared service key. The server verifies the declared binding. It cannot attest to the model running on another computer, endpoint ownership or licence terms.

Inject `CF_AGENT_KEY` from the local secret store. If the inference endpoint requires its own bearer token, supply it separately as `CF_AGENT_MODEL_TOKEN`. Keep secrets out of command arguments, images and the repository. Set the other process variables using the returned `resource`, `client` and `workspaceId`. Set the consent value only after checking both destinations and the website.

```dotenv
CF_AGENT_MCP=https://crawl.example/mcp
CF_AGENT_CLIENT=office-agent
CF_AGENT_WORKSPACE=692680a7-6bd7-41aa-b9d8-38d4c814045e
CF_AGENT_DOMAIN=garden.example
CF_AGENT_ENVIRONMENT=own_computer
CF_AGENT_MODEL=local/chat:8b
CF_AGENT_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions
CF_AGENT_CONSENT=self-hosted-inference-and-proposals
```

Use the model name accepted by your endpoint, up to 100 characters. It must start with a letter or digit and may also contain `.`, `_`, `:`, `/` and `-`. The endpoint accepts OpenAI-compatible chat completions with `messages`, `model`, `max_tokens` and `stream: false`. Use HTTPS except on loopback. URLs cannot include credentials, query strings or fragments. Redirects are refused.

If the server supports structured output, set `CF_AGENT_MODEL_FORMAT=json_schema`. The client sends its proposal schema with the request. This helps small models return JSON instead of formatted text. Leave the variable unset for other servers. The client always validates the response, rejects additional fields such as approvals and checks page addresses against the selected website.

Run `node main.mjs` for one pickup. For a server, set `CF_AGENT_ENVIRONMENT=own_server` and run `node main.mjs --watch` to check every 30 seconds when idle.

## Connect a Linux server over HTTPS

1. Select **Own server**, then issue a separate proposer key per client. Make sure the container can reach both HTTPS addresses and that each certificate covers the corresponding hostname. Inside the container, `127.0.0.1` refers to the container itself.
2. Run `docker build -t cf-external-agent .` from the copied directory. Save the settings from the previous example outside the build directory in `/etc/crawlfoundry/writer.env`. Use the client name you received and adapt the values below. Define each variable only once.

```dotenv
CF_AGENT_ENVIRONMENT=own_server
CF_AGENT_ID=7eb945bc-a7c8-4086-a7db-a6bb534e2ea7
CF_AGENT_MODEL=local/writer
CF_AGENT_MODEL_URL=https://model.example/v1/chat/completions
```

3. Inject `CF_AGENT_KEY` and, if required, `CF_AGENT_MODEL_TOKEN` into the launching process from the secret store. Restrict Docker and settings file access to authorized operators.
4. For a private certificate authority, save its **public CA certificates** in PEM format at `/etc/crawlfoundry/ca.pem`. If MCP and the model use different private CAs, include both in the same file. UID 1000 in the container needs read access. Keep private keys on their respective servers. If both certificates are already trusted, omit the two lines containing `--mount` and `NODE_EXTRA_CA_CERTS`.

```sh
docker run --rm --name cf-writer --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --cpus=1 --memory=256m --pids-limit=64 \
  --mount type=bind,source=/etc/crawlfoundry/ca.pem,target=/run/cf-ca.crt,readonly \
  --env NODE_EXTRA_CA_CERTS=/run/cf-ca.crt \
  --env-file /etc/crawlfoundry/writer.env --env CF_AGENT_KEY --env CF_AGENT_MODEL_TOKEN \
  cf-external-agent
```

The container needs no inbound ports. The example resource limits apply to the client. The model runs separately. If the CA file changes, restart the client with the updated file. Keep certificate verification enabled.

For two simultaneous tasks, start a second container with its own name, settings file, matching `CF_AGENT_ID` and key. Assign each task to the correct combination of agent, model and `grantId`. The model must support two concurrent requests. `CF_AGENT_RUNS=2` lets one client handle two tasks sequentially.

The default command waits on `empty` and exits after returning one successful task. To stop the running client, use `docker stop --timeout 15 cf-writer`. A `stopped` result with `"released":true` confirms hand-back. A hard interruption can leave an active claim. Follow the [recovery steps](#recover-after-an-interrupted-request).

## Test a local model

The optional lab uses a disposable database, a loopback MCP server and two sample audit findings. It assigns each task through REST, restarts the server and checks the selected model and key before submitting a title edit for human review. Run it from the checkout only with a dedicated, unmetered model server. The server test runs the bundle with Node permissions enabled and checks the Dockerfile without starting Docker.

One tested CPU configuration uses [llama.cpp b13554](https://github.com/ggml-org/llama.cpp/releases/tag/b13554) with the Apache 2.0 licensed model [Qwen2.5 0.5B Instruct Q8_0](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67). Verify the runtime's signed release attestation and the GGUF file's SHA-256 (`ca59ca7f13d0e15a8cfa77bd17e65d24f6844b554a7b6c12e07a5f89ff76844e`). Set a temporary `LLAMA_API_KEY` for the model process only. From the directory containing the verified file, start the server with the following options.

```sh
llama-server -m qwen2.5-0.5b-instruct-q8_0.gguf --alias qwen2.5-0.5b-instruct-q8_0 --host 127.0.0.1 --port 8080 --offline --no-ui --no-agent --no-ui-mcp-proxy --no-slots --no-jinja --chat-template chatml --no-mmproj --temp 0 --seed 7 --parallel 1 --threads 4 --ctx-size 4096 --log-disable
```

In the test process set `CF_TEST_AGENT_LAB=unmetered-loopback`, `CF_TEST_AGENT_PORT=8080`, `CF_TEST_AGENT_MODEL=qwen2.5-0.5b-instruct-q8_0` and inject the same temporary secret as `CF_TEST_AGENT_TOKEN`. Run `node --test tests/db/external-agent-local.ts`. Check for two released runs, zero charges and proposals awaiting review. Stop the model server and discard its temporary key.

## Control and recover

- Give each machine its own proposer key. Two runners can work on different briefs at the same time. Once one starts inference, the same brief version cannot start a second automatic model call, even after a restart. Approval applies only to the reviewed proposal.
- After a temporary MCP outage the client retries a proposal or release at most twice, after one and three seconds, within the original time limit. In watch mode this also applies to pickup. Each retry keeps the original request or run ID. The client never retries inference. A denied request or a persistent outage stops the process.
- `CF_AGENT_ID` optionally filters by assigned agent UUID. It does not expand the rights of the website key. An eligible task needs a goal or a user instruction, an active assigned agent and no pending or approved proposal.
- `CF_AGENT_RUNS` limits successful tasks per process to 1–50, default 1. `CF_AGENT_TIMEOUT_MS` limits work on a task to 1,000–120,000 ms, default 60,000. The client requests at most 2,048 output tokens. It stops on error, key expiry, one hour of runtime, Ctrl+C or SIGTERM. A stopped client cannot force the model server to stop its own computation.
- Only `task_pull` with `claimed` carries a brief. The client records dispatch through `task_report`, checks authorization every five seconds during inference and submits through `task_propose`. A `ready` proposal awaits a human decision.
- Managers can list proposer keys with `GET /api/v1/workspaces/{workspace}/proposers` and stop a client with `POST /api/v1/workspaces/{workspace}/proposers/revoke` and `{"grantId":"…"}`. This immediately ends claims. To also withdraw reading, the owner sends `POST /api/v1/workspaces/{workspace}/settings/readers/revoke` with `{"id":"…"}` using the same grant ID. There is no automatic renewal.

### Recover after an interrupted request

Check the task and its latest run in an authorized session before reassigning it. Use `GET /api/v1/workspaces/{workspace}/tasks/{package}`. Withdrawing the assignment also withdraws a pending proposal.

- For `pickup_failed`, check connectivity and the MCP TLS certificate. Verify the client name, website and environment. Check `active` and `expiresAt` using `GET /api/v1/workspaces/{workspace}/proposers`.
- If the key has expired, the owner issues a new one. Update `CF_AGENT_KEY` and the corresponding connection settings. **Reload the task after the key is issued.** Issuing the key increments `revision` even if the brief is unchanged. An older version returns HTTP 409. Use the current version to assign outstanding tasks to the new `grantId`. Restarting the process cannot extend the grant.
- If pickup returns `same`, the client stops without running the model. A claim can still be active. Check whether another process is working on it.
- If submission returns `unconfirmed`, the proposal may already be saved. The client hands the claim back as `released` when delivery is uncertain. Check `proposal` and the run ID. Keep an existing proposal for review.
- If the CLI prints `"released":false`, the hand-back was never confirmed. This can happen even after `ready`. Check the run before taking action.
- If no proposal arrived and the original client has stopped, a manager can withdraw the assignment and assign the task again. Use the current versions and a new UUID as `key` for each change. An abandoned claim expires within 30 minutes of the last report or earlier with the proposer key. After inference has started, a fresh brief is required to run again.
