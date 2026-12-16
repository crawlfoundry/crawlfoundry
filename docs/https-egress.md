# Isolate HTTPS requests to your verified site

[Deutsch](de/https-netz.md) · [Approve or revoke a site](public-https.md)

The default browser service has no network. Use this optional profile only on a dedicated Linux installation for one site you own. The controller does not create an outbound network or change the host firewall. Keep the profile disabled until you have independently verified the network. The [isolated HTTPS lab](https-lab.md) remains separate.

## Prepare the boundary

1. Retain the browser image, unprivileged user, read-only filesystem, resource limits, seccomp, dropped capabilities and `no-new-privileges` from [Compose](../deploy/templates/compose.yaml). Run one browser process. The only shared mount is the private worker socket volume at `/srv/crawl/bridge`. Give the browser no product network, host services, Docker socket, credentials or application secrets.
2. Provide a dedicated point-to-point Linux network namespace. The service requires one non-loopback IPv4 address and only direct `/32` routes to the resolver and approved website IPv4 addresses. No default, LAN, alternative routing table or external IPv6 route is allowed. The service checks its interfaces, Linux route files and process restrictions at startup and again before each connection.
3. Enforce an independent deny-by-default filter outside the browser. Permit DNS only to the designated resolver on UDP/TCP 53 and TLS only to the reviewed IPv4 destinations on TCP 443. Also enforce these destinations after address translation. Block host, administration, private, reserved, metadata and installation addresses. Network namespace checks cannot attest to the host filter or upstream routing.
4. Verify the actual network with controlled peers and synthetic DNS before use and after every change. Confirm zero connections to protected peers for a changed or mixed DNS answer, a foreign redirect, a metadata address, an IPv4-mapped IPv6 address and an embedded resource. Confirm that no protected content reaches evidence or a reader. If any check is missing, keep the network disconnected.

## Configure the browser

Set both variables exclusively on the isolated browser. Omit `CF_HTTPS_PROFILE`, `CF_PREVIEW_ORIGIN`, `CF_PREVIEW_SLOT`, proxy variables, Node debug flags and custom trust settings. Restart the browser and wait for the worker to recognize the exact profile.

- `CF_PUBLIC_HTTPS_PROFILE` takes the exact private JSON from `approve-public-https`. It binds the organization, workspace, HTTPS origin, approval ID and expiry. Individual and hourly profiles last at most 24 hours. An explicitly [scheduled series](public-https.md#schedule-a-limited-series) also binds the frequency. Daily profiles expire within seven days and weekly profiles within 28 days.
- `CF_PUBLIC_HTTPS_NETWORK` takes a separate [JSON object](../apps/worker/src/gateway/targets.ts). Replace all placeholders below. The example cannot enable outbound access.

```json
{
  "approvalId": "<same UUID as in the profile>",
  "contact": "<public mailbox on the exact approved hostname>",
  "nameserver": "<fixed public IPv4 resolver>",
  "destinations": ["<reviewed public website IPv4>", "<reviewed website IPv6 if present>"],
  "own": ["<browser IPv4>", "<installation and egress public addresses>"]
}
```

List each address once. Include all reviewed A and AAAA addresses, up to 16, including at least one IPv4 address. The browser checks both answer sets on every hop and connects to a validated IPv4 literal. Include all of the installation's own addresses in `own`, up to 64, including at least one public address. Never include a resolver or an installation address among the website destinations. A changed address outside the list requires a fresh review.

## Bound the audit and stop requests

The worker checks access before each DNS lookup and again before each GET. TLS uses the approved hostname and bundled roots. The public contact appears in the `CrawlFoundry` user agent. Use a monitored role mailbox, never a private login. The gateway sends one request at a time at least a second apart. It checks `robots.txt` before HTML and stops on a stricter crawl delay, an unsupported request rate, HTTP 429 or 503. Set `User-agent: CrawlFoundry` and `Disallow: /` in the site's robots file to opt out. Rules are cached within one run for at most 60 seconds.

Each audit has 90 seconds plus 1.5 seconds per page, so 5,000 pages get about two hours at one request per second. Each fetch has 15 seconds, with a 4.5-second limit per hop and up to five same-origin redirects per resource. The gateway accepts uncompressed UTF-8 text or HTML up to 512 KiB. It sends no account credentials and follows no query links. A failed TCP connection can use one other approved IPv4 address once per run, subject to the same checks. Standard audits load no scripts, frames or assets. For [optional rendering](renderer.md), only the gateway can retrieve up to four same-origin script paths per page. Redirects are blocked for scripts. The separate Chromium service stays offline.

For immediate shutdown stop the browser, [revoke the grant](public-https.md), remove both variables and return to the default disconnected service. A replacement grant needs a new matching network configuration. Never reuse an earlier approval ID.

## Site crawl service

One-click site crawls ([ADR 0008](adr/0008-site-crawl.md)) use one fetch service for the websites of all workspaces. Enable it with the [site crawl overlay](../deploy/templates/site-crawl.yaml). Add `"siteCrawl": { "contact": "crawler@your-domain.example" }` to `instance.json`, place `site-crawl.yaml` from the templates next to `compose.yaml` and restart the services. The contact appears in the user agent. Without it the service does not start.

- The service sets `CF_SITE_CRAWL=1` and `CF_CRAWL_CONTACT`. `CF_CRAWL_DNS` optionally pins one public resolver.
- It keeps the unprivileged process, dropped capabilities, `no-new-privileges` and seccomp and checks them at startup and before every connection.
- Every DNS answer must be public and outside the installation, otherwise the whole name is refused. Connections go to the validated IPv4 literal only. Redirects stay on the same origin. robots.txt, Crawl-delay and the host pool apply.
- Drop private, link-local, metadata and installation ranges for the browser container in the host firewall as a second line of defense.
- On a developer machine `tools/developer.ts` starts the same gateway in-process without the operating system checks. Set `CF_CRAWL_CONTACT` or `crawl.json` with `{ "contact": "…" }` next to the developer data to send a contact.
