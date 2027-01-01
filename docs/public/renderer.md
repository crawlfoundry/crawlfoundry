# Audit websites that build their content with JavaScript

A crawl reads the original HTML. If a website creates titles, headings or links only in the browser, the operator can add a local Chromium service. Crawls then compare the original with the rendered page. The service has no network connection. The fetch service supplies pages and scripts, and Chromium only replays them. There is no external account and no price per page, only the load on your own server.

The same service prints client reports as PDF. Every report gets a browser of its own that has no network, runs no scripts and closes afterwards. While it prints, the service renders one page less at a time. Without the service reports are available as HTML, CSV, Excel and JSON.

Check **System → Services** first. [Installation](installation.md#javascript-rendering) explains automatic activation. Use the steps below if your release has no browser image or you want to select your own.

## Build and enable

You need the source of your installed release, a Linux x64 Docker host with Docker Compose and working unprivileged user namespaces for Chromium. Reserve two CPUs and 1 GiB of memory in addition to the base installation. The service then renders two pages at a time. The installer always uses this size.

1. [Enable crawls](installation.md#crawl-public-websites) and check a normal crawl first. Choose a maintenance window, because switching the service recreates the worker and application containers.
2. Build the image from the repository root and enable its exact ID.

```sh
node deploy/start.mjs --check &&
  node deploy/start.mjs --build &&
  image=$(docker build --quiet --pull --no-cache apps/renderer/dist) &&
  node dist/cf.mjs renderer --home "$HOME/crawl/instance" --image "$image" &&
  node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Look for the expected image ID and `ready: true` under `renderer`. Use only images you built and reviewed. The service renders a built-in offline page before it accepts work and stops if Chromium cannot do that within 90 seconds.

## Choose what to render

Once the service is running, open **Crawler** in the website settings. Choose **Change** next to **JavaScript**. The setting applies to new crawls.

- **Automatic** groups pages by address pattern and structure and renders three pages of each group. If one of them differs clearly, every page of the group is rendered. Pages that are obviously built in the browser are rendered at once. About 5% of the remaining pages serve as a control sample.
- **On every page** renders every page up to the page limit.
- **Off** keeps the crawl to the original HTML.

The report keeps the original values and adds only what differs, with the reason why the page was rendered. A crawl renders for at most 50 minutes. After that the remaining pages keep their HTML result. Automatic selection can miss single changed pages. Choose **On every page** if every page matters.

An audit [approved with proof of ownership](public-https.md#approve-a-site-you-own) can render up to 50 pages.

## Limits

- Per page: HTML and result up to 512 KiB each, up to 48 scripts of the same website, 2 MiB per script and 8 MiB in total, 15 seconds.
- Scripts of other hosts, tracking, additional API calls, frames, service workers and downloads do not run. A blocked or failing script appears as a finding and the page keeps the state it reached. Some web apps can therefore only be checked in part.
- A page counts as finished once it stayed unchanged for a quarter of a second. After three seconds the service takes the current state and marks it.
- Every page gets its own browser context. Cookies and storage never reach another page. The rendered page is not stored.
- The renderer checks content. It does not measure layout or loading speed.

Several crawls share the service fairly. A small crawl never waits for a large one to finish.

## Mobile and desktop

The renderer uses a mobile window of 412 × 823 pixels. Where the desktop version of a page can differ, it renders that version in 1350 × 940 pixels too. The report switches between **Mobile** and **Desktop**.

## Measure Core Web Vitals

The lab measures how fast a sample of pages loads. It is off by default. Start the installation first. You need Docker with Linux amd64, nftables, a spare CPU core and 1.5 GiB of free memory. On Docker Desktop, check how many resources Docker can use.

Use your verified installer for the installed version. Set `IMAGE` to its full address including the digest and use your installation name.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" lab --name crawlfoundry --enable
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name crawlfoundry
```

The installer downloads the matching image, creates a random key and connects the worker. Check that `lab` and `lab-firewall` are healthy. Only the helper forwards DNS requests to Docker. The browser cannot connect to port 53, private networks or metadata addresses. Block your installation's own public addresses for `lab-crawl-egress` on the host as well. After a restart the browser waits for the firewall. Keep the sandbox and network rules in place.

Each instance measures one page at a time. If the lab fails, the measurement is unavailable. Crawls, startup, updates and backups can continue. Check `status`, correct the cause and run `start` again. Updates replace the bundled image. For offline updates, load the matching image in advance.

For a source build, run `corepack pnpm --filter @crawlfoundry/lab build` and `docker build --quiet apps/lab/dist`. Use `node dist/cf.mjs lab --home "$HOME/crawl/instance" --image sha256:…` with the full reviewed image ID. Updates keep this choice. Rebuild regularly for Chromium security fixes.

Replace `--enable` or `--image sha256:…` with `--disable` to stop both containers and remove the lab key and definitions. A restored installation starts with the lab off. Enable it again after recovery.

## Correct errors or disable the service

If the service does not start, check the processor load, the memory, the image, user namespaces and seccomp. Keep the sandbox and the network isolation. Docker restarts the browser automatically unless it was stopped. After three failed starts, correct the cause and run `node dist/cf.mjs start --home DIR` to retry. Use `status` for a live check. If rendering fails during a crawl, the report uses the original HTML and marks the result as partial.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Updates keep your local image ID. Rebuild the image regularly to receive Chromium security fixes and keep the previous image ID for a rollback. Database backups do not contain the image. A restored installation starts without rendering.
