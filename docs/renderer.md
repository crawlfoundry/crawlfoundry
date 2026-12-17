# Audit a site that builds its content with JavaScript

[Deutsch](de/renderer.md) · [Installation](installation.md) · [Network boundary](https-egress.md) · [Design decision](adr/0006-rendering.md)

Standard HTTPS audits read the original HTML. A [site crawl](#rendering-inside-a-site-crawl) can also render a sample of its pages when the service is enabled. For a site that creates titles, headings or links in the browser, you can add a local Chromium service. It has no network connection. The existing fetch gateway reads the approved pages and scripts. No external rendering account or per-page purchase is involved. Allow for the host's own CPU, memory, bandwidth and maintenance costs.

## Build and enable

Use the source for your installed release on a Linux amd64 Docker host. You need Docker Compose, the repository's Node and pnpm versions, working unprivileged user namespaces for Chromium and the ability to load the supplied seccomp profile. Reserve two CPUs and 1 GiB of RAM in addition to the base installation. This renders two pages at a time. See [capacity](#capacity-fairness-and-several-instances) for larger hosts. A build contacts the package registries and Debian mirrors. Audits use only the selected local image.

1. Complete [public HTTPS approval](public-https.md) and check a normal HTML audit first. Keep the installation running. Choose a maintenance window between jobs because switching the service recreates the worker and application containers.
2. Build from the repository root. The generated context includes the browser adapter, Playwright and a Dockerfile with the pinned Node base. The build installs Debian's current Chromium security updates.
3. Enable the exact local image ID with the matching installer. Adjust the instance path to your existing installation.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
corepack pnpm package:renderer
docker build --pull --no-cache -t crawl-foundry-renderer:local apps/renderer/dist
image=$(docker image inspect --format '{{.Id}}' crawl-foundry-renderer:local)
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --image "$image"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Look for the expected image ID and `ready: true` under `renderer`. Use only images you built and reviewed. An image ID pins the contents. It does not establish who built it.

Before accepting requests, the service starts Chromium's slim headless shell, or the full browser if the shell fails, and renders a built-in offline document with it. The test runs a script, changes the page and measures layout. The usual page size limit and 15-second deadline apply. If the first render times out during a cold start, the service tries the same offline document once more in a fresh browser context. Neither attempt accesses a website. If neither browser passes, the service stops. Startup has a total limit of 90 seconds.

Audit pages keep their 15-second deadline. The startup retry never applies to them. After DOMContentLoaded a page counts as finished once its DOM stayed unchanged for 250 milliseconds and every replayed file was answered. A page that keeps changing, for example with a ticker, returns its current DOM after three seconds and is marked as such instead of failing. If a browser call remains stuck for 18 seconds, the service exits within another five seconds so Docker can restart it. A crashed tab only fails its own page. A crashed browser is replaced for the next page.

## Verify the result

On the approved website, start an interactive public HTTPS audit, select JavaScript and confirm the scope. Check the source label and a known heading or link that only appears after script execution. Run the normal HTML audit separately if you need the original markup. Compare like sources. Scheduled checks, exports, previews and private labs keep their original modes.

- Each JavaScript audit can inspect up to 50 pages. The overall budget is 30 seconds plus 30 seconds per page. Rendering has 25 seconds plus 30 seconds per page and 15 seconds per page load. The service renders several pages at once. Every page gets its own browser context, which is closed afterwards, so cookies, storage and caches never reach another page or run.
- Inline code and up to 48 distinct same-site script paths per page can run under the site's content security policy and a stricter local policy. Script files are served as JavaScript and end in `.js` or `.mjs`. A query string such as `?v=7` is allowed. Chunks a page loads at runtime are fetched through the gateway and the page renders once more with them. Redirects are excluded. Scripts shared between pages are retrieved once per job and sent to the service once. Later pages refer to them by content hash. The service keeps them in memory for this job only. Each document and resulting DOM is limited to 512 KiB, each script to 2 MiB and all scripts of one page to 8 MiB.
- The gateway applies the existing access, IP, rate and robots checks. The browser only replays supplied files. It cannot reach the internet, the app or the database. It receives no account credentials. Neither the raw page nor the JavaScript nor the rendered DOM is stored as an audit snapshot.
- Scripts of other hosts, tracking and ad hosts, additional API calls, frames, service workers and downloads are outside this scope. A blocked or failing script no longer fails the page. It is reported as a finding (`render_resource_blocked`, `render_script_error`) and the page keeps the DOM it reached. Some single-page apps cannot be evaluated this way. An early stable DOM can miss later changes. The check assesses content. It does not measure layout or loading speed.

## Rendering inside a site crawl

A confirmed public HTML site crawl can render pages while it crawls. The crawl dialog offers three choices once the service is enabled.

- **Automatic per template** (default): the worker groups pages by path pattern and by a structural fingerprint of the raw HTML. It renders three pages of each template and compares title, robots, canonical, H1, text, links and structured data. If one sample differs clearly, every page of the template renders within the budget. Pages that are obviously client-rendered, such as an empty app root or a noscript hint, render at once. About 5 % of the remaining pages render as a deterministic control sample.
- **All pages**: every page renders, up to the page limit of the crawl.
- **Off**: the crawl stays HTML-only.

Each page keeps its raw HTML facts. The audit stores only the rendered values that differ, why the page rendered and diagnostics. The run summary lists each template with its decision and reasons. Rule set 11 adds five findings: `rendered_content_delta`, `rendered_metadata_delta`, `rendered_links_delta`, `render_script_error` and `render_resource_blocked`. They compare only with runs of rule set 11 or later.

A run renders at most `CF_RENDER_PARALLEL` pages at once (default 4) and at most `CF_RENDER_RUN_MINUTES` minutes (default 50). Templates found late render after the crawl within the same budget. A busy service halves the run's width and the worker waits for `Retry-After`. When the budget ends, the summary reads **Partly rendered** and the remaining pages keep their HTML result. A run continued after a restart does not render the pages it replays from its journal.

Measured on a developer machine with four tabs and the stored corpora of crawlfoundry.com (57 pages) and matthiasramahi.de (60 pages): rendering every page reached 275 to 500 pages per minute and no page failed, against 17.5 % and 100 % failures with the previous script rules. Automatic mode rendered 33 and 27 pages. With deviations built into one template, it missed 1 of 19 changed pages. With single changed pages spread over templates, it missed 3 of 6.

## Mobile and desktop

Since rule set 13 every crawl requests its pages as a mobile browser, as Google indexes them. The user agent is an Android Chrome string followed by `(compatible; CrawlFoundry/0.1; +mailto:<contact>)`. It never claims to be Googlebot. Before rule set 13 the crawler sent only `CrawlFoundry/0.1 (+mailto:<contact>)`. The renderer uses a mobile viewport of 412 × 823 pixels by default and a desktop viewport of 1350 × 940 for desktop jobs.

A confirmed public HTML crawl fetches the desktop version only where it can differ: pages that answer `Vary: User-Agent`, a mobile request that redirects to another host (a separate mobile site) and samples per template with the same planner as rendering (three samples, a differing sample pulls in the whole template, plus a control sample). Once twice eight pages matched and no page differed or sent `Vary: User-Agent`, further templates start as identical and only the control sample checks them. Pages without a difference keep no desktop values, the mobile values stand for both. A page with a difference stores only the differing desktop values, the run stores a summary per template. The Site Audit switches between **Mobile** and **Desktop** in its header, the address carries `?device=desktop`.

Measured with 200 pages: crawlfoundry.com needed 25 extra requests on 202 (+12 %) and 14.6 instead of 13.5 seconds, matthiasramahi.de (138 pages) 17 extra requests on 166 (+10 %) with no measurable extra time. Neither site differed.

## Capacity, fairness and several instances

The service renders `CF_RENDER_TABS` pages at once in one browser. Without the variable the tab count follows the container: one tab per CPU, one CPU kept free from three CPUs on, at most 16 tabs and only as many as the memory limit holds at about 300 MB per tab plus 400 MB. Measured with replayed pages, one tab needs 120 to 260 MB and the browser with the service about 400 MB. Each page's script heap is capped at 512 MB (`CF_RENDER_TAB_HEAP_MB`).

| Host                               | `CF_RENDER_CPUS` | `CF_RENDER_MEMORY` | `CF_RENDER_PIDS` | `CF_RENDER_SHM` | Tabs |
| ---------------------------------- | ---------------- | ------------------ | ---------------- | --------------- | ---- |
| Small self-hosted server (default) | 2                | 1g                 | 256              | 512m            | 2    |
| 8 cores, about 10 crawls at once   | 6                | 3g                 | 512              | 1g              | 6    |
| 16 cores, about 10 crawls at once  | 12               | 5g                 | 768              | 2g              | 12   |

Set the variables in the environment of the installer call that enables the renderer. Allow 128 processes plus 48 per tab.

Several jobs share the tabs fairly. Each job has its own queue, and the service takes the next page from the jobs in turn, so a job with 5,000 pages never delays a small job by more than one page per tab. `CF_RENDER_TABS_PER_RUN` caps the tabs of one job. A full queue (`CF_RENDER_QUEUE`, `CF_RENDER_QUEUE_PER_RUN`) or a page that waited 30 seconds answers HTTP 429 with `Retry-After`. Above 90 % of the memory limit no new page starts until running pages finish. The browser is replaced after 500 pages (`CF_RENDER_RECYCLE_PAGES`) or above 75 % of the memory limit, once its pages finish. A worker sends up to four pages of a job at once (`CF_RENDER_PARALLEL`).

`GET /metrics` on the socket reports tabs, running and waiting pages, jobs, pages per minute, rendered, failed and refused pages, browser restarts, memory and the script cache.

```sh
docker compose exec renderer node -e "require('node:http').get({socketPath:'/srv/crawl/render/render.sock',path:'/metrics'},r=>r.pipe(process.stdout))"
```

Several renderer instances can run side by side. Give each its own service and volume, mount each volume read-only into the worker, for example at `/srv/crawl/render-2`, and list the sockets in `CF_RENDER_SOCKETS` (`/srv/crawl/render/render.sock,/srv/crawl/render-2/render.sock`). A job stays on one instance so its scripts stay cached there. A busy instance hands the page to the next one. To use a second server, run a worker with its own renderer there. The renderer never listens on a network. The installer does not create additional instances yet.

## Recover or disable

If all tabs are busy, the page waits in the service queue. A full queue answers with a retry time and the worker waits up to two minutes. If Chromium stays busy, is unavailable or is unable to finish a page, the worker can reuse the original HTML within the remaining page and time budget. The report marks the HTML-only result as partial. No mixed DOM/HTML result is published. A failed initial HTTPS request, expired permission or robots denial cannot be bypassed with the renderer. If the origin is offline, a separately supplied HTML export remains available with its own source label.

Docker uses the shell in the image to check for the local socket before starting the Node health check. Readiness requires an HTTP 204 response from `/health` over the socket. The supplied Debian image includes the required shell.

If startup or the self-test fails, check CPU use at startup, the installed image, memory, namespace support and seccomp configuration. Keep the sandbox, local socket and network isolation intact. After correcting the host, run the enable command again. To return to HTML-only operation, use the matching installer.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

If a supported upgrade changes `renderer.yaml`, disable the renderer with the existing installer first. After the upgrade, enable it with an image for the new version.

Keep the previous image ID available for rollback. Rebuild regularly for Chromium patches and test the new ID before retiring the old one. Treat images as separate deployment artifacts. Recover the local image or rebuild it on a replacement host. A restored installation starts with rendering disabled. Once you finish recovery, use the command above to enable the service again, then verify the image ID and health. Database backups do not contain the browser image or its temporary state.
