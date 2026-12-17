# Measure Web Vitals in an isolated lab service

[Deutsch](de/lab.md) · [Installation](installation.md) · [Network boundary](https-egress.md) · [Design decision](adr/0006-rendering.md)

Site Audit can optionally measure Core Web Vitals (FCP, LCP, TBT, CLS, TTI, transfer weight and diagnostics) on a sample of pages using Chromium with DevTools throttling (`mobile-slow4g-v1`). The lab browser runs as its own optional Docker service (`apps/lab`) instead of inside the worker. It has no database access, no credentials for user accounts and no connection to the state or cache networks.

## Build and enable

Use the source for your installed release on a Linux amd64 Docker host with Docker Compose, Node 24, working unprivileged user namespaces for Chromium and the supplied `renderer.seccomp` profile. Reserve at least one dedicated CPU core and 1.5 GiB of RAM per lab instance so measurements do not contend for CPU.

1. Build the lab service bundle and Docker image from the repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @crawlfoundry/lab build
docker build --pull --no-cache -t crawl-foundry-lab:local apps/lab/dist
image=$(docker image inspect --format '{{.Id}}' crawl-foundry-lab:local)
```

2. Generate a shared service secret of at least 32 printable non-space ASCII characters (for example `openssl rand -base64 32`) and copy `deploy/templates/lab.yaml` alongside `compose.yaml` and `renderer.seccomp`.
3. Configure the environment variables for Compose:

- `CF_LAB_IMAGE`: exact local image ID (`sha256:…`)
- `CF_LAB_SECRET`: shared secret used on both `lab` and `worker`
- `CF_LAB_REPLICAS`: `0` (off), `1`, or more replicas
- `CF_LAB_URLS`: comma-separated base URLs on `lab-control`, one entry per instance. With one replica use `http://lab:8090`. With several replicas list each container by its Compose name (for example `http://crawlfoundry-lab-1:8090,http://crawlfoundry-lab-2:8090`). One shared name counts as one instance, so a run then measures only one page at a time.

Before opening the HTTP port, the service validates Chromium startup and CDP pipe communication offline (`Browser.getVersion` and a fresh context probe). If startup fails, the process exits within 90 seconds.

## Mobile and desktop profiles

Each page is measured with the mobile profile `mobile-slow4g-v1` first. While the run's lab budget lasts, the lab then measures the desktop profile `desktop-dense4g-v1` (1350 × 940, no CPU slowdown, 40 ms latency, 10 Mbit/s). A tight budget drops desktop first. The run records the desktop state as `measured`, `partial`, `budget` or `none`, and the performance view names it when the **Desktop** view lacks values. A run that reuses lab results of an earlier run does not copy desktop values.

## Scaling, queue behavior and outages

- **Zero instances (`CF_LAB_URLS` empty):** Lab measurements stay disabled. Audits complete normally and the performance view reports that lab measurements are not available in this installation. Leave `CF_LAB_URLS` empty whenever `CF_LAB_REPLICAS=0`, otherwise every sampled page is stored as not measured.
- **One or more instances:** The worker distributes page measurements round-robin across `CF_LAB_URLS`. Each lab instance runs strictly **one measurement at a time** (`slots: 1`) so parallel tabs never distort Web Vitals. Scale throughput only by running additional instances or replicas (ideally pinned to separate CPU cores).
- **Queue and overload:** Each instance holds a bounded waiting queue (`CF_LAB_QUEUE`, default `4`, wait limit `CF_LAB_QUEUE_WAIT_MS`, default `30000` ms). When full or waiting too long, it answers HTTP `429` with `Retry-After`. The worker client immediately fails over to the next healthy instance or waits for the shortest `Retry-After` up to two minutes.
- **Outage tolerance:** If an instance is unreachable or fails, the worker skips it for a short cooldown and uses remaining instances. If all instances fail, affected pages are recorded as unmeasured while the crawl report stays valid.
- **Health and metrics:** `GET /health` returns HTTP `204` when healthy (`503` otherwise). `GET /metrics` (requiring `Authorization: Bearer <CF_LAB_SECRET>`) reports `slots`, `active`, `queued`, `measured`, `failed`, `rejected`, `perMinute`, `restarts`, `browserPages`, `memoryBytes` and `memoryLimitBytes`.

## Security boundary

Every existing target restriction stays enforced inside the lab service:

- **Input contract:** `POST /measure` requires `Authorization: Bearer <CF_LAB_SECRET>` checked with constant-time `timingSafeEqual` and accepts only `PublicHttpsOrigin` and `CrawlPath` (`packages/contracts/src/lab.ts`). No workspace, organization, operation or database identifiers cross the boundary.
- **DNS and IP pinning:** Before each measurement, the service resolves the hostname (via system DNS or `CF_LAB_DNS`) and passes every returned address through `selectPublicAddress` (`apps/lab/src/targets.ts`). Private, loopback, link-local, metadata, reserved, non-IPv4-only and `CF_LAB_OWN_IPS` addresses—as well as mixed public/private DNS answers—are rejected immediately. Chromium launches with `--host-resolver-rules=MAP <host> <ip>, MAP * ~NOTFOUND`, `--no-proxy-server`, disabled DNS-over-HTTPS and disabled non-proxied WebRTC UDP, and restarts whenever the target host or pinned IP changes or after `CF_LAB_RECYCLE_PAGES` pages (default `25`).
- **Context isolation and request interception:** Every page uses a fresh incognito `BrowserContext` with HTTP cache and service workers disabled. `Fetch.requestPaused` allows only `https:` requests matching the exact audited `url.host` and rejects everything else with `BlockedByClient`. `WebSocket`, `WebTransport` and `RTCPeerConnection` are blocked in the page script.
- **Network isolation:** `deploy/templates/lab.yaml` attaches `lab` only to the internal `lab-control` network and `crawl-egress` (`enable_ipv6: false`), never to `state`, `cache`, `frontend` or the `bridge` socket. Configure the host firewall on `crawl-egress` to drop private, link-local, metadata and installation addresses as a second line of defense.

## Local development

Set `CF_LAB_BROWSER=1` (or an explicit Chromium executable path) when running `corepack pnpm dev:local`. `tools/developer.ts` starts a local `apps/lab` instance on `127.0.0.1` with an ephemeral port and secret and passes `CF_LAB_URLS` and `CF_LAB_SECRET` to the worker automatically.
