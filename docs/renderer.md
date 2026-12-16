# Audit a site that builds its content with JavaScript

[Deutsch](de/renderer.md) · [Installation](installation.md) · [Network boundary](https-egress.md) · [Design decision](adr/0006-rendering.md)

Standard HTTPS audits read the original HTML. For a site that creates titles, headings or links in the browser, you can add a local Chromium service. It has no network connection. The existing fetch gateway reads the approved pages and scripts. No external rendering account or per-page purchase is involved. Allow for the host's own CPU, memory, bandwidth and maintenance costs.

## Build and enable

Use the source for your installed release on a Linux amd64 Docker host. You need Docker Compose, the repository's Node and pnpm versions, working unprivileged user namespaces for Chromium and the ability to load the supplied seccomp profile. Reserve one CPU and 1 GiB of RAM in addition to the base installation. A build contacts the package registries and Debian mirrors. Audits use only the selected local image.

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

Before accepting requests, the service renders a built-in offline document. The test runs a script, changes the page and measures layout. The usual page size limit and 15-second deadline apply. If the first render times out during a cold start, the service tries the same offline document once more in a fresh browser context. Neither attempt accesses a website. Any other failure or a second timeout stops the service. Startup has a total limit of 55 seconds.

Audit pages keep their 15-second deadline. The startup retry never applies to them. If the browser remains stuck for 18 seconds during a job, the service exits within another five seconds so Docker can restart it.

## Verify the result

On the approved website, start an interactive public HTTPS audit, select JavaScript and confirm the scope. Check the source label and a known heading or link that only appears after script execution. Run the normal HTML audit separately if you need the original markup. Compare like sources. Scheduled checks, exports, previews and private labs keep their original modes.

- Each JavaScript audit can inspect up to ten pages. The overall budget is 30 seconds plus 30 seconds per page. Rendering has 25 seconds plus 30 seconds per page and 15 seconds per page load. The service processes one page at a time in a fresh browser context.
- Inline code and up to four distinct same-origin script paths per page can run under the site's content security policy and a stricter local policy. Script files must be explicit in the initial document, served as JavaScript and end in `.js` or `.mjs`. Redirects and query strings are excluded. Scripts shared between pages are retrieved once per job. Each document, script and resulting DOM is limited to 512 KiB.
- The gateway applies the existing access, IP, rate and robots checks. The browser only replays supplied files. It cannot reach the internet, the app or the database. It receives no account credentials. Neither the raw page nor the JavaScript nor the rendered DOM is stored as an audit snapshot.
- Third-party bundles, additional API calls, frames, service workers and downloads are outside this scope. Some single-page apps cannot be evaluated this way. An early stable DOM can miss later changes. The check assesses content. It does not measure layout or loading speed.

## Recover or disable

If Chromium is busy, unavailable or unable to finish a page, the worker can reuse the original HTML within the remaining page and time budget. The report marks the HTML-only result as partial. No mixed DOM/HTML result is published. A failed initial HTTPS request, expired permission or robots denial cannot be bypassed with the renderer. If the origin is offline, a separately supplied HTML export remains available with its own source label.

Docker uses the shell in the image to check for the local socket before starting the Node health check. Readiness requires an HTTP 204 response from `/health` over the socket. The supplied Debian image includes the required shell.

If startup or the self-test fails, check CPU use at startup, the installed image, memory, namespace support and seccomp configuration. Keep the sandbox, local socket and network isolation intact. After correcting the host, run the enable command again. To return to HTML-only operation, use the matching installer.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

If a supported upgrade changes `renderer.yaml`, disable the renderer with the existing installer first. After the upgrade, enable it with an image for the new version.

Keep the previous image ID available for rollback. Rebuild regularly for Chromium patches and test the new ID before retiring the old one. Treat images as separate deployment artifacts. Recover the local image or rebuild it on a replacement host. A restored installation starts with rendering disabled. Once you finish recovery, use the command above to enable the service again, then verify the image ID and health. Database backups do not contain the browser image or its temporary state.
