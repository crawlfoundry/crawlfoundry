# Get started

Crawl Foundry checks websites, keeps each finding with its evidence and shows after a correction whether it worked. This page leads from a new installation to the first closed task.

## Before you begin

Install Crawl Foundry with the [installation guide](installation.md) or sign in to an existing installation. The person who installed it enables crawls of public websites once with `node dist/cf.mjs crawler --contact ADDRESS`. Without that step you can still [check exported HTML files](#check-exported-html-files).

## Run the first crawl

A new account starts with the page **Your first website**. Enter the domain and choose **Start audit**. It reads up to 2,000 pages and names the highest price before that. For every further website:

1. Choose **Add website** on the dashboard and enter the domain. Pick a client if the website belongs to one.
2. Open **Site Audit** and choose **New crawl**. Check the page limit and choose **Start crawl**. Nothing runs before that.
3. Watch the live view or leave the page. The crawl continues on the server. You can [stop it](site-audit.md#when-a-crawl-stops-early) at any time.

The crawler follows robots.txt and only fetches public addresses. The [guide to public websites](public-https.md) explains limits, schedules and what the crawler sends.

## Work on a finding

1. Open a finding in **Site Audit**. It names the reason, the affected pages and the correction.
2. Choose **Create work package**. The original evidence stays with the work package, even after the crawl details expire.
3. Correct the page in your own system and choose **Mark as applied**.
4. Choose **Start recheck**. The result compares the same page with the same settings. A missing measurement never counts as a fix.

The percentage in the overview is the share of checked pages without an error. Warnings can remain at 100%. Under **Crawls** you compare two runs. **Structured data** lists missing or conflicting fields for six common formats. These notices do not affect the percentage and do not decide whether Google shows a rich result.

## Check exported HTML files

Choose **New crawl** and **Upload HTML files** to check pages before they go live. Select a single homepage or a folder with `index.html`.

- One check takes up to 25 pages, 512 KiB per page and 4 MiB in total.
- **Choose paths before reading files** limits a larger folder. Separate paths with commas and use a trailing star for everything below, for example `/shop/*`. The homepage always stays selected.
- Scripts never run. An export cannot show HTTP status or redirects, and a file that is missing in the export proves no broken link.

Use the same selection for a recheck.

## Connect your data

- **Overview → Search** connects Search Console. Sign in with Google and confirm the matching property.
- **Overview → Visitors** starts the built-in tracking or connects Umami, Google Analytics, Matomo, Plausible or Cloudflare Web Analytics.
- **Organization → Settings → Connections** lists all accounts with their last successful fetch.

Opening a page or changing [the period](periods.md) only reads saved data. Choose **Fetch trend** for missing history. **Daily report** repeats the fetch on the server without an open browser. It is off until you enable it, and it needs a new confirmation after you change the account or restore a backup.

**Google index** in **Site Audit** monitors up to 50,000 pages of the website. A manager chooses **Start monitoring** first. It is free and shows which pages are indexed, why others are not, and what changed. Google allows 2,000 checks per property and day, so a full round over 50,000 pages takes about a month. New pages come first and pages with clicks are checked every week. A page only counts as dropped after a second check on another day. **Check now** asks Google about up to 25 pages at once. An alert reports pages that dropped out.

## Research keywords and rankings

Paid data needs an account of the installation or your balance. Every purchase shows its maximum price first.

- [Find keywords](keyword-discovery.md) from your own data, suggestions and paid sources.
- [Measure rankings](rankings.md) once or on a schedule, also [for several places in a city](area-tracking.md).
- [Look up a domain](domain-overview.md) and its links.
- [Check any domain, brand or question](tools.md) without adding a website.
- [Follow answers of AI systems](visibility.md).

## Report to clients

Under **Reports**, choose **Check coverage** first. Every source ends on its own last measured day. Then create the report, review it and share it. Saved reports keep their figures and dates. **Completed work** counts confirmed corrections and their latest recheck.

- Save chapters, order and design as a **template** and start the next report from it. All websites of the organization can use it.
- Load a finished report as HTML, CSV, Excel or JSON, and as PDF if the operator enabled the [renderer](renderer.md).
- Send it now or at a later time. Addresses that an agent or a program names for the first time wait until you confirm them once.
- A deleted report stays in the trash for 30 days. Its links stop at once and work again after you restore it.

Under **Organization → Balance** you find [the monthly statement per client](billing-report.md).

## Next steps

- [Invite people and set roles](users.md), [limit spending](spending.md) and [top up the balance](payments.md).
- [Change your account](account.md), language and theme.
- [Connect an agent or your own program](mcp.md) with REST or MCP.
- [Look up an error code](errors.md).
