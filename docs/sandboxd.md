# Offline checks in a virtual machine

`sandboxd` runs one Python check of an agent in a Firecracker guest without network, disk or credentials. It belongs to the execution decision in [ADR 0012](adr/0012-action-center-execution.md) and exists only for an isolated Linux lab. The normal installation leaves it off, ships no guest image and has no fallback to a host interpreter.

## Boundary

- The maker of a manually started task may call `sandbox_python` once per run. [PostgreSQL](../packages/database/migrations/agent_direct_sandbox.sql) checks scope, assignment, brief, lease and funding before the offer, before dispatch, every 500 ms and before the result. Losing the authorization closes the socket.
- Only the separate [host controller](../deploy/sandbox/controller.ts) reaches the Docker API. It is root, so keep it on a dedicated host. The worker sees one private Unix socket. No Docker socket, key or client flag enters the guest.
- The input is at most 16 KiB of Python and, when approved, up to 16 text files of a [read-only repository source](public/repository-read.md), 64 KiB in total. A check on source files may answer only `pass` or `fail`.
- The guest has two CPUs, 1 GiB of memory, one process and 8 KiB of output. It runs at most five seconds, start and execution together 15 seconds.
- The controller records each run under `/var/lib/cf-sandboxd` before it creates the guest. Keep these markers across updates and never delete one to retry. Failed cleanup withholds the result and blocks the service.

Treat every result as untrusted text.

## Build and run the lab

Use a dedicated Linux x64 host with KVM and Docker Engine. Prepare Firecracker, an uncompressed kernel, the [seccomp profile](../deploy/sandbox/container.seccomp) and the CPython files for the guest offline, together with a reviewed `artifacts.json` of their SHA-256 digests.

```sh
node deploy/sandbox/build.ts INPUT REVIEWED_LOCK_SHA256 NEW_OUTPUT
CF_SANDBOX_LAB=1 node tests/release/sandbox.ts all
CF_SANDBOX_LAB=1 node tests/release/sandbox.ts disconnect
```

Install the output read-only at `/opt/cf-sandbox` and the [systemd unit](../deploy/sandbox/cf-sandboxd.service). Afterwards `docker ps -aq --filter label=org.crawlfoundry.offline-v1` must be empty. A missing KVM device ends the service with status 69.

| Test                                                                                                           | Proves                                                                    |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`sandbox-systemd.sh`](../tests/release/sandbox-systemd.sh)                                                    | Restart, stop and loss of the guest. Stops services, dedicated host only. |
| `node tests/release/sandbox-no-kvm.ts NEW_OUTPUT`                                                              | Refusal without KVM in an offline guest                                   |
| [`agent-direct-sandbox.test.ts`](../tests/db/agent-direct-sandbox.test.ts) with `CF_AGENT_SANDBOX=firecracker` | The path from the task to the result with simulated models                |

## Full profile

`node deploy/sandbox/build.ts --lab "$lab"` creates the [operator command](../deploy/sandbox/lab.ts) for one installation. `start` runs calculations only, `repository` adds the [read-only GitHub service](public/repository-read.md), `stop` restores the regular app. All three need `CF_SANDBOX_HOST=isolated-lab`, `--home DIR` and `--confirm`. Starting the agent can process open tasks and spend money, so check schedules and budgets first. Stop the profile before an update or recovery.

Before any rollout, review image provenance, syscall filters, device isolation, limits under load and cleanup after host loss on the target hardware.
