# Agents outside the platform

`apps/external-agent` holds two programs. [The guide for users](public/external-agent.md) covers setup and recovery.

## Own computer

An organization connects one computer that runs the official program of a provider (Claude Code, Codex or Gemini CLI). Only the model moves there. The agent service keeps playbook, tools, approvals and task state and executes every tool. The web server only stores and forwards messages. A run is an ordinary `jobs.agent_run` with environment `own_computer` and a maximum of 0 cents.

| Route                                        | Caller  | Purpose                                                    |
| -------------------------------------------- | ------- | ---------------------------------------------------------- |
| `GET`, `DELETE /organizations/{id}/computer` | Session | State of the computer, disconnect                          |
| `POST /organizations/{id}/computer/code`     | Manager | One-time code, valid for 15 minutes                        |
| `POST /computer/pair`                        | Code    | Exchanges the code for the device key                      |
| `POST /computer/beat`                        | Device  | Reports program, sign-in and models, receives the next run |
| `POST /computer/runs/{runId}/tools`          | Device  | Asks the agent service to execute one tool                 |
| `POST /computer/runs/{runId}/end`            | Device  | Ends the run with an outcome                               |

- All paths start with `/api/v1`. The device key opens only the device routes. It is no session, API key or MCP key and grants no agent function.
- The sign-in of the provider stays on the computer. The [protocol](../apps/external-agent/src/computer/protocol.ts) and the [contract](../packages/contracts/src/computer.ts) use strict objects, so no address, plan or credential can leave it.
- A computer without contact for three minutes counts as `silent`. If the service stops, `jobs.recover_agent_runs` closes the run.
- A restored installation has a new epoch, so every device key of a backup is void.
- `CF_COMPUTER_PACKAGE` names the package address. Without it the app offers no own computer. `CF_COMPUTER_SUBSCRIPTION=1` allows a subscription instead of an API key and must be set for the web server and the agent service.

## Own model endpoint

`main.mjs` takes one task over MCP, asks a self-hosted model for a proposal and hands the task back. It uses `task_pull`, `task_report`, `task_propose` and the release of the claim with a proposer key for one website. It has no tools, shell or repository access. Inference is never repeated for the same brief version. The server can check the declared model but cannot attest what another computer runs.
