# Get started

Crawl Foundry checks websites, keeps each finding with its evidence and shows after a correction whether it worked. This page leads from a new installation to the first closed task.

## Before you begin

[Install Crawl Foundry](installation.md) or sign in to an existing installation. New online self-hosted installations enable public crawls by default. A contact address is optional. If crawls are off when you start the first audit, setup shows the operator the command to [enable them](installation.md#crawl-public-websites), `crawler --enable`. You can always [check exported HTML files](#check-exported-html-files).

## Run the first crawl

As the operator, you can add a website at the end of [setup](installation.md#set-up-your-installation). **Start the audit** runs a free check here. If the button reads **Add website**, it saves the site and leaves the audit for later.

If your role allows you to add websites, **Your first website** guides you through your first addition. Enter a domain you are allowed to check. The app shows a maximum price for up to 2,000 pages. Choose **Start audit** to accept the offer. If the check is unavailable or your balance is too low, **Add website** saves the site without starting a crawl.

For additional websites, follow these steps.

1. Choose **Add website** on the dashboard and enter the domain. Pick a client if the website belongs to one.
2. The first audit opens automatically. Choose **New crawl**. You can also find it under **Site Audit**. Check the page limit and choose **Start crawl**. Nothing runs before that.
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

- **Overview → Search** connects Search Console and Google Analytics. Choose **Connect with Google** and sign in once. Back in the app the window shows the matching property of both services, and **Connect** takes them over. If a tick is missing, it says so and catches up on that one alone. You can leave out a service or choose another property.
- Open **Overview → Visitors → Set up monitoring**. If your installation offers [measurement through Connect](connect.md#measure-visitors-with-connect), it is preselected for new sources. Check the domain and data location before confirming. This works even on `localhost`. In this case, the remaining sources appear under **Other options**. Depending on your setup, you can measure on your own server or connect Umami, Google Analytics, Matomo, Plausible or Cloudflare Web Analytics.
- **Organization → Settings → Connections** lists all accounts with their last successful fetch. **Connect** and **Fix** open the window of the service in place. If several websites are possible, it first asks which one.

For an external analytics account, choose **Check again** to check access or **Connect again** to replace the credentials. With Connect, pairing again stops the existing measurement. [Check which data you keep before starting over](connect.md#pause-purchases-stop-measurement-or-start-over).

The overview initially shows saved data. If you have permission to refresh the source, the visitor view can retrieve new readings automatically while it is open. Choose **Fetch trend** for missing history in [the selected period](periods.md).

The **Daily report** runs on the server even when your browser is closed. For new external accounts, setup enables it after the first successful fetch. For both Connect and built-in tracking, enable it yourself under **Connection**. It needs a new confirmation after you change the Google account or restore a backup.

**Gone** in the Google search table lists queries or pages that brought clicks in the period before and none now. The line below the table says how many of your clicks the listed queries explain, because Google does not name rare ones.

**Google index** in **Site Audit** monitors up to 50,000 pages of the website. A manager chooses **Start monitoring** first. It is free and shows which pages are indexed, why others are not, and what changed. Google allows 2,000 checks per property and day, so a full round over 50,000 pages takes about a month. New pages come first and pages with clicks are checked every week. A page only counts as dropped after a second check on another day. **Check now** asks Google about up to 25 pages at once. An alert reports pages that dropped out.

## Research keywords and rankings

Paid data needs an account of the installation or your balance. Every purchase shows its maximum price first.

- [Find keywords](keyword-discovery.md) from your own data, suggestions and paid sources.
- [Measure rankings](rankings.md) once or on a schedule, also [for several places in a city](area-tracking.md).
- [Look up a domain](domain-overview.md) and its links.
- [Check any domain, brand or question](tools.md) without adding a website.
- [Follow answers of AI systems](visibility.md).

## Write down a task yourself

Choose **Create task** in the **Action Center**. Describe the change, select the page and choose who will do the work. For a single page, Crawl Foundry adds the title, clicks, position and open findings. An agent starts only after your approval.

Did you make the same change on several pages, such as two language versions? Select the first page. If you see a choice of assignees, choose **Myself**. Select **Add another page**. Enter one path such as `/pricing` or one full URL from the same website per line. Leave out query strings and fragments. Check the page count and choose **Create**. Once all the changes are live, choose **Mark as done**. With Google Search Console connected, you can compare the combined search clicks for up to 50 pages.

Under **Action Center → Impact**, the four Google Search figures cover the dates shown. The comparison uses as many days from the previous period. Gaps in the chart mean daily figures are missing. Google can still supply a total for the whole period.

## Report to clients

Under **Reports**, choose **Check coverage** first. Every source ends on its own last measured day. Then create the report, review it and share it. Saved reports keep their figures and dates. **Completed work** counts confirmed corrections and their latest recheck. It also compares the Google clicks 28 days before and after each correction, or says why there is no figure yet.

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
