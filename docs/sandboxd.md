# Offline checks in a Firecracker guest

The [execution decision](adr/0012-action-center-execution.md) remains proposed.
The [one-shot daemon](../apps/worker/src/sandboxd/main.ts) is for an isolated
Linux acceptance lab. The normal installation leaves it disabled. No guest
image, deployment, repository access or paid VM service is activated by default.

## Trust boundary

The isolated agent worker may offer `sandbox_python` to the maker of a manually
started task. [PostgreSQL](../packages/database/migrations/agent_direct_sandbox.sql)
checks the current scope, role, environment, assignment, brief revision, lease,
generation and funding before offering the tool, before dispatch, every 500 ms
during execution and before releasing the result. Losing authorization closes
the socket. Each run can start one VM. The VM cannot make purchases.

On a self-hosted installation the operator confirms the model, task and maximum
cost for each run. Only the approved task appears in the task list. The agent
cannot open another task or start another agent. Planning ends on assignment.
Starting the maker requires a fresh quote and confirmation. Handing the task
back also ends the run without starting the strategist. Budget reservations
and settlement still apply.
The disposable wallet profile requires a matching ledger reservation. The
cloud service cannot use this lab.

Only the separate [host controller](../deploy/sandbox/controller.ts) has access
to the local Docker API. It has root privileges. Keep it on a dedicated host.
The isolated worker sees only its private Unix socket via a read-only mount
for GID 1000. No third process or container may access the directory. The host
passes a separate 0700 directory to each disposable container. The daemon
accepts one job whose digest matches that container and exits after teardown.
No Docker socket, host command, model key or client-selected flags enter the VM.
The vsock frame carries version 1, at most 16 KiB of Python and, when authorized,
the exact selection of text files. Never include a secret.
The worker treats stdout as untrusted text and records no program or stdout in
tool diagnostics.

## Read-only task sources

The worker receives an optional [source adapter](repository-read.md). An extra approval binds
the organization, workspace, task, run generation, repository, revision,
commit, ordered paths, grant and expiry. The worker checks it before and after
the read, every 500 ms and before accepting output. A changed binding discards
the result. The model cannot select files. Only [regular text blobs](../packages/contracts/src/repository-source.ts)
are eligible, up to 16 files, 16 KiB each and 64 KiB in total. The guest
creates new root-owned files with mode 0444 under `/source`. A repository
check may return only `pass` or `fail` on success. Never treat a generic
calculation without a source directory as repository evidence. The credential
filter covers known patterns and cannot guarantee the absence of private data.
Review each file before granting access.

## Prepare a disposable Linux x86-64 lab

1. Prepare trusted offline inputs in a dedicated directory away from application
   data. Put `firecracker`, an uncompressed `vmlinux` and the reviewed container
   seccomp profile `seccomp.json` at its top level. Review the [x86-64 lab
   profile](../deploy/sandbox/container.seccomp) before copying it under that name.
   It restricts sockets to AF_UNIX and blocks new namespaces. Enable virtio-mmio, virtio-vsock,
   initramfs, ELF and script support in the kernel. Under `root/` place only
   regular files for CPython 3 at `usr/bin/python3`, the standard library,
   dynamic loader, all dependencies and `libseccomp.so.2`. Resolve links in a
   separate trusted preparation step. Never copy a host filesystem.
2. Provide an independently reviewed `artifacts.json` with the lowercase
   SHA-256 digests under `firecracker`, `vmlinux` and `seccomp`. Its fourth key
   `guest` maps each exact relative path below `root/` to its digest.
   Use the pinned project toolchain from the checkout root and run
   `node deploy/sandbox/build.ts INPUT REVIEWED_LOCK_SHA256 NEW_OUTPUT`.
   The [offline builder](../deploy/sandbox/build.ts) checks these bytes, adds
   the [guest init](../apps/worker/src/sandboxd/guest/init.py), writes a stable
   newc archive and bundles both services. Compare manifests of two clean builds.
   A matching digest does not prove that the image boots.
3. Only in an authorized lab, place the reviewed output at `/opt/cf-sandbox`
   under root ownership, read-only. Preload the exact Node image ID from
   [images.json](../deploy/templates/images.json). Install the pinned Node
   executable at `/usr/local/bin/node` and the [systemd unit](../deploy/sandbox/cf-sandboxd.service).
   The host requires KVM 10:232 with a dedicated device group, Docker Engine
   API v1.47 and private cgroup v2 namespaces. The [fixed container profile](../deploy/sandbox/engine.ts)
   has no network, no capabilities, no-new-privileges, a read-only root and
   temporary scratch space. It runs as 1000:1000, with at most 64 tasks,
   two CPUs and 1536 MiB. Start and stop with `systemctl start cf-sandboxd`
   and `systemctl stop cf-sandboxd` on the isolated host only.
4. Bind only `/run/cf-sandboxd/control` read-only at `/run/cf-sandboxd` for the
   trusted non-root lab peer (1000:1000). Run the [offline probes](../tests/release/sandbox.ts)
   from the matching checkout with pinned dependencies. The peer needs no network,
   Docker socket, credentials or application data.

   ```sh
   CF_SANDBOX_LAB=1 node tests/release/sandbox.ts all
   CF_SANDBOX_LAB=1 node tests/release/sandbox.ts disconnect
   ```

   Expect twelve results from `all`. These cover calculation, sockets, process,
   memory, CPU and time limits, binary and excessive output, read-only files,
   restricted results and replay. The second probe disconnects twelve times
   during provisioning. Before stopping the controller, check that each accepted
   run left its marker and that both commands below return no entries on the host.
   Repeat the cleanup check after a live disconnect, forced stop and host restart.

   ```sh
   docker ps -aq --filter label=org.crawlfoundry.offline-v1
   find /run/cf-sandboxd -name 'cf-offline-*'
   ```

5. To test the full agent path in that lab only, configure the separate
   [agent login](agent-key.md) with the reviewed grants in
   [agent-role.sql](../deploy/agent-role.sql). Existing isolated logins need
   the extra execute grant for `jobs.authorize_agent_sandbox(uuid,integer)`.
   The [lab override](../deploy/sandbox/agent-lab.yaml) sets
   `CF_AGENT_SANDBOX=firecracker` only for the isolated Linux worker.
   Use simulated models and a disposable database. Missing runtime, peer,
   digests or KVM block the check. There is no host interpreter fallback.

   For a [disposable integration test](../tests/db/agent-direct-sandbox.test.ts),
   give the lab peer the pinned Linux PostgreSQL test dependencies and writable
   scratch space in `/tmp` and `.agent-work/staging`. Run from the checkout root.

   ```sh
   CF_AGENT_KEY_MODE=isolated CF_AGENT_SANDBOX=firecracker CF_SANDBOX_LAB=1 \
     node --test tests/db/agent-direct-sandbox.test.ts
   ```

   Expect one new VM marker for the full test. It starts with a sample audit
   and a manual assignment. The maker counts pages missing a canonical link.
   The test also covers cancellation on a changed brief and handback. It uses local roles,
   simulated model responses and a synthetic key. It checks denials, duplicate
   confirmation, budget settlement and the absence of wallet charges. Without
   the lab flag, the test simulates the guest as well.

Each VM has two vCPUs, 1 GiB RAM and no disk or network device. The guest runs
as UID/GID 65534 under a syscall allowlist with a 128 MiB address space, one
process, three CPU seconds, five wall seconds and 8 KiB stdout. The daemon
limits boot and execution to 15 seconds and the full container lifetime to
60 seconds. The worker allows at most 20 seconds within its existing deadline.

The controller accepts at most two concurrent jobs. Before creation it
atomically records the run ID and digest under `/var/lib/cf-sandboxd`. Preserve
these markers across upgrades and restarts. A second generation cannot reuse
the run. Cleanup verifies container ID, name and label against the marker.
Unknown ownership blocks cleanup and requires operator review. The controller
withholds the result on cleanup failure. Startup and the stop hook reconcile
leftovers. Never clear a marker to retry an ambiguous operation.

## Verify the systemd lifecycle

Install the matching controller and unit together. Run `systemctl daemon-reload`
after replacing the unit on the dedicated lab host. On start,
`ExecStartPost` checks the main process, the socket owner and permissions and
a local connection. It submits no job. A stale socket cannot make the
service ready. A missing KVM device makes the main process exit with status 69. After a crash, inspect `systemctl status cf-sandboxd` and the cleanup
result. The service stays stopped until an explicit start. Keep the markers
and resolve any cleanup failure before starting again.

The [interruption test](../tests/release/sandbox-systemd.sh) deliberately
stops services and kills a disposable driver and the controller. Use only a
dedicated offline lab with loopback only, an empty Docker daemon, the pinned
Node image, KVM, systemd as PID 1 and an installed but stopped `cf-sandboxd`.
On the build machine, bundle the test peer in a fresh output directory.

```sh
corepack pnpm exec esbuild tests/release/sandbox.ts --bundle --platform=node \
  --format=esm --target=node24 --outfile=NEW_OUTPUT/probe.mjs
```

Transfer only `probe.mjs` and `tests/release/sandbox-systemd.sh` to a separate
test directory. Verify their hashes, then run as root there.

```sh
CF_SANDBOX_SYSTEMD_LAB=1 sh sandbox-systemd.sh
```

For driver loss, stop, restart and controller crash, expect the interrupted
request and its replay to return no output. Each fresh calculation must pass.
The test leaves eight new markers and stops the controller. Confirm that
no VM container or worker socket remains.

## Smoke test without KVM

Run `node tests/release/sandbox-no-kvm.ts NEW_OUTPUT` from the checkout root
on the build machine. Transfer only the four generated files into a fresh
offline Linux x86-64 guest and verify their checksums. Use Node 24, an empty
local Docker daemon with cgroup v2 and the Node image pinned in
[images.json](../deploy/templates/images.json). Attach no NIC, host share,
forwarded port, secret, KVM device or VM artifact. Run as root inside the
guest from the output directory.

```sh
CF_SANDBOX_NO_KVM_LAB=1 sh sandbox-no-kvm.sh
```

The [test](../tests/release/sandbox-no-kvm.sh) starts the actual controller
against the local Docker API, then the driver as PID 1 in a locked container
with Docker's default seccomp profile. Both must exit with status 69 when KVM
is absent. The driver checks networking, privileges and cgroups first. Loose
directory permissions must fail earlier with status 1. No endpoint or container
may remain. Discard the guest afterwards. This test cannot demonstrate a
Firecracker boot or qualify the custom VM seccomp profile.

## Dedicated self-host lab

Use the [combined start and stop commands](repository-read.md#start-and-stop-the-profile) for a full read-only profile with app, GitHub service and agent. The instructions below test individual components separately. Use one start method per installation.

With a self-host installation the `crawlfoundry` platform worker runs on your
own Linux server. The task setting `own_server` selects an external agent with
a separate MCP grant. It cannot start this worker. Without KVM the isolated
checks remain disabled. The gVisor option proposed in ADR 0012 is unavailable.

Use the dedicated lab described above. Follow [installation](installation.md)
in `selfhost` mode and [isolated credentials](agent-key.md) through database
setup. Keep the app and regular workers running. The `cf_agent` login also
needs `jobs.authorize_repository_read(uuid,integer)`. Skip the ordinary
`agent-start` command, which loads no lab overlay. Build the operator command
on this host from the reviewed checkout matching the installation, with
`dist` present. The command binds to this directory and the release manifest's
SHA-256 digest. Protect the checkout, installation and lab paths against writes
from other users.

```sh
dir="$HOME/crawl/instance"
lab="$HOME/crawl/cf-lab.mjs"
node deploy/sandbox/build.ts --lab "$lab"
```

The [operator command](../deploy/sandbox/lab.ts) runs locally with access
to the protected control directory and local Docker engine. Starting the agent
can already process eligible jobs and incur charges. Review schedules, budgets,
model access and the disposable installation first. Keep production secrets
out of the lab. Choose one startup mode.

- For calculations only, run `CF_SANDBOX_HOST=isolated-lab node "$lab" start --home "$dir" --confirm`.
- For a dedicated read-only [GitHub test app](github-runtime.md), allow only
  a reviewed test repository with `access: "read"`. Provide a regular file
  at `$dir/secrets/github-app` with mode 0400 for UID 10001. Create a separate empty
  `/run/cf-github` owned by 10001:10001 with mode 0750.
  Prepare the [socket directory](repository-read.md) and an empty external
  bridge network with the project-specific name below. Enforce egress rules
  at the external firewall. Only the broker may reach GitHub. The command cannot verify
  these controls. It recreates the app with the [repository overlay](../deploy/sandbox/repository-lab.yaml).
  Only the separate read-only broker gets GitHub credentials.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
CF_GITHUB_EGRESS_NETWORK="$project-github-egress" CF_SANDBOX_HOST=isolated-lab \
  node "$lab" repository --home "$dir" --confirm
```

Then authorize the connection and [grant the precise file selection](repository-read.md).
After jobs finish, run `CF_SANDBOX_HOST=isolated-lab node "$lab" stop --home "$dir" --confirm`
before any update, host shutdown or recovery. This stops the agent and the broker and restores
the regular app configuration. Stop the host service afterwards. On interruption,
inspect the app, agent, networks and sockets. If restoration is uncertain,
stop the disposable installation with `node dist/cf.mjs stop --home "$dir"`.

## Remaining release gates

The offline lab ran Firecracker 1.19.0 with Linux 6.18.65 and CPython 3.11
on nested KVM under WSL2. It covered a real worker request, disconnects and
controller restart after a forced stop. The model and website were synthetic.
In a separate PID namespace, systemd 252 ran the unit with a dedicated Docker
service. Tests included loss of the Firecracker process, Docker shutdown,
missing KVM and an inactive socket. This used a minimal test root.
Before rollout, independently review image provenance and syscall filters.
Verify the host boot sequence, device isolation, limits under load and cleanup after
host loss on the target hardware. Retain uncertain receipts during
reconciliation. Full builds, writable checkouts and artifact export remain
outside this read-only path. Preview and publication have separate approvals.
