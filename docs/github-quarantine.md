# Import an independently checked change

The [quarantine reader](../apps/server/src/github-quarantine.ts) is disabled
by default. This is the handoff to the [forge](github-forge.md) for a run
branch that is still absent on GitHub. Keep it disabled until the installation
has a trusted source of local changes and an independent checker. The
[read-only guest](sandboxd.md) cannot produce such a change. Its `pass`
output, a task description and an agent's own approval are insufficient.

## Trust and files

Use separate, unprivileged Linux identities for the checker, the offline
collector and the GitHub broker. Keep every mount private to the stated participants.

1. The checker gets the complete target from the authorized task and repository
   binding. It must compare the exact replacement bytes against the frozen
   base, validate the run ref and independently pass the required local checks.
   Never sign arbitrary input or run project scripts on the host. The checker
   alone holds its dedicated Ed25519 private key.
2. The [collector](../apps/server/src/github-quarantine-collect.ts) gets only
   the signed report, a pinned public key and its separate seal key. Run it
   without a network, GitHub credentials, signing service or database access.
   Mount the input at `/run/cf-github-checks` read-only. Place its trusted
   Ed25519 public key in `github-quarantine-checks` as a 44-byte SPKI DER file
   under `CF_SECRET_DIR` (default `/run/secrets`). Never accept a key from
   the report directory.
3. Give just the collector and GitHub broker a separate random 32-byte
   `github-quarantine` secret in their secret directories, encoded as 64
   lowercase hex characters. Use mode 0400 or 0440 for input and secret
   files. Mount a persistent directory at `/run/cf-github-quarantine`,
   owned by the collector, mode 0750 with a dedicated shared group. Mount it
   read-only on the GitHub broker. Neither workers nor guests get any of these mounts.

## Signed report and import

The checker writes `report.json` as the UTF-8 bytes of `JSON.stringify`
without a trailing newline. Its detached Ed25519 signature over those exact
bytes is `report.sig` (64 raw bytes). The strict object contains the following
fields. The maximum report size is 192 KiB.

| Field             | Verified value                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`        | `cf-github-checks-v1`                                                                                                                                                                     |
| `origin`, `epoch` | Exact HTTPS application origin and installation epoch UUID                                                                                                                                |
| `ref`             | `refs/heads/cf/<runId>`                                                                                                                                                                   |
| `target`          | [GithubQuarantineTarget](../packages/core/src/github-quarantine.ts) with the full connection, run ID and proposal binding                                                                 |
| `evidence`        | [GithubQuarantineEvidence](../packages/core/src/github-quarantine.ts) with the base commit, UTC `createdAt` in milliseconds, `checks` equal to `passed` and the checked replacement files |

Only existing regular text files under the authorized root are eligible.
The [file contract](../packages/contracts/src/repository-source.ts) limits
each file to 16 KiB, the total to 64 KiB and the selection to 16 files.
Review the contents for secrets independently. No field accepts a head,
instruction, approval, shell command or Git destination.

In an authorized offline lab, set `CF_ORIGIN`, `CF_EPOCH` and
`CF_GITHUB_QUARANTINE=1` for the collector. From the trusted checkout run
`node apps/server/src/github-quarantine-collect.ts`. Import and read both reject
future timestamps and reports one hour old or older. The collector creates a
single record per exact target without replacing a previous result. A failed
write may leave a blocked record. Investigate it before any recovery. Protect
these files as private repository content and remove expired records under
the installation's retention policy.

The GitHub broker requires both `CF_GITHUB_APP=1` and `CF_GITHUB_QUARANTINE=1`.
The forge verifies the seal, live base and original files. It computes a
single child commit and the patch digest before review. Publication requires
the separate, current approval for this exact plan and `merge` access.
Import alone performs no GitHub operation.

Run `node --test tests/fast/github-quarantine.test.ts` with synthetic inputs.
This tests the file handoff into the forge. It does not certify a Git proxy,
local project checks, Linux mount isolation or GitHub publication.
