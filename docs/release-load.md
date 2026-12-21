# Record release load and endurance

[Deutsch](de/release-last.md) · [Release procedure](release.md) · [Raw event schema](../tools/release-load.ts)

The private evidence for one build is a continuous version 1 `measurements.jsonl`. A separate workload controller must observe the actual isolated Linux amd64 installation. Keep its process, clock and output pipe running through all worker restarts. Confirm the machine limits and running image digests independently. The recorder can verify the event sequence, identities and arithmetic. The lab operator remains responsible for accurate probes and the completeness of the observed events.

## Capture

Prepare `build.json` with the exact `commit`, `version`, `lock`, `web`, `migrations`, `bundle`, `schema`, `platform` and six `images` fields of the upcoming [signed record](../deploy/attestation.ts). Compare the fingerprint with the one produced from the running deployment. Abort on any build change.

```sh
node tools/release-observations.ts --id build.json
CF_ISOLATED_INSTALL_TEST=yes node tools/release-observations.ts --record build.json "$CF_RELEASE_EVIDENCE" < "$LAB_EVENT_PIPE"
node tools/release-observations.ts --summary build.json "$CF_RELEASE_EVIDENCE"
```

Connect a private, live pipe to the workload controller. Use `labProbe(runningBuild, writeLine)` from [the recorder](../tools/release-observations.ts). Send each event with `probe.report(event)`. Run interactive reads through `await probe.read(mode, query, checkedRequest)`. Resolve the callback only after validating the response and tenant scope. Abort on an error. Only timing and query type enter the pipe. Other controllers can send the same compact JSON objects with fields `build` (fingerprint) and `event`, one LF-terminated line each. Never send credentials, URLs, response content or customer data.

The recorder creates a new file, assigns the run UUID, consecutive sequence, UTC Unix milliseconds and monotonic elapsed milliseconds. It accepts a maximum of 1 GiB and 2,048 bytes per line. Stop on interrupted sampling. Preserve the partial file for diagnosis and restart in a fresh directory. Replaying a saved stream cannot supply elapsed time.

## Workload and checks

1. Send `start` with `suite` set to `release`, four CPUs, 8 GiB, the configured worker `slots` and a dedicated lifetime `jobLimit` for both cohorts. Start with empty counters. Include the same readings in `start`, `health` and `finish`. Sample at least once every five minutes and after each restart. Use the actual worker start time `workerStartedMs`, cgroup peak `peakBytes` for the whole stack, `oomKills`, queue `active` and `queued`, job budget `held` and `used`, `databaseBytes` and `logBytes`. Require 168 hours on both clocks, ten distinct observed worker restarts, bounded concurrency and no memory kill. Review database, backlog and log growth independently.
2. Follow the [queue workload](../tools/measure-queue.ts). Report each unique accepted operation as `accepted` with its UUID. With processing paused, confirm at least 1,000 simultaneously due jobs in the queue and send `burstDue` with that exact count in `due`. Resume processing. Report one terminal `completed` per ID with `success` from the actual outcome. Include at least 100 `queue` dashboard reads while jobs are pending.
3. Drain the burst and spread another 50,000 or more short jobs across all 24 hours. The first new admission opens the rolling day. Only jobs both admitted and successfully finished within that day count. Exhaust the dedicated limit, then send the HTTP status and error of one extra attempted admission in `overBudget`. Require a 4xx `limit_reached`. All work must reconcile to the budget, with zero losses or overages.
4. After the synthetic rehearsal, measure actual authorized HTTP crawls separately in `plain` and `rendered` modes. Send `crawl` with mode, ID and transport `http` on registration and `crawled` with the ID and verified page count on success. For each mode complete one baseline of at least 10,000 pages. Then register four or more overlapping runs. During overlap take at least 100 reads each of `dashboard`, `summary`, `details` and `board` as in [the audit test](../tools/measure-audit.ts). The result takes the lower baseline page count and lower peak overlap across modes. It takes the highest nearest-rank p95 of all query groups including the queue dashboard. Each must be below 300 ms.
5. Send `finish` with the drained counters and close the pipe. Independently recompute the summary. Copy the exact `load` object including the SHA-256 digest of the original bytes into the release record before signing. Keep the raw file out of the public update channel. The release gate rejects a different signed value, build or digest. Existing local benchmarks, accelerated runs and `fixture` tests provide no release evidence.
