# Get started

Add a website, start your first audit and check a correction.

## Return to a draft

If your session expires, sign in with the same account in the same tab. Open the same website and editor to resume an unsaved task, instruction, document, company text or chat message. Saving or signing out clears the draft. Reloading the tab can lose it. Keep passwords, keys and codes out of these fields.

If you run the installation, choose **Your own mail server** when creating, scheduling or sending a report. Setup opens in the same window. Use the back arrow to return to your draft.

If you need to [top up](spending.md#top-up-during-a-purchase), request more budget or change a program’s access in a window, use the back arrow or Escape to return to your draft.

If closing would discard entries, choose **Keep editing** or **Discard** at the bottom of the window. Escape at this point keeps your entries.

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

## Find your way around

The last part of the path at the top is the page title. Use the earlier parts to go back. Below the path, look for tabs or filters on the left and tools on the right. Point at an icon to see its name. **…** shows more tools when space is tight.

On a website, look to the right of the page title for **Search**, the **Notifications** bell, **Help**, **Report a problem** and **Account**. With billing access, you also see the [balance](billing-report.md) beside the search field. Select your initials for the [account menu](account.md).

Press **Ctrl K** or **⌘ K** on a Mac to jump to [Search](chat.md#search). **Ask AI** comes first. Search finds areas, settings, websites, keywords, crawled pages, tasks and reports. The arrow keys choose a match and Enter opens it. **Show all matches** opens a bar at the right edge that groups matches by kind and stays open while you work through them. Drag its left edge to change the width, **Esc** closes it. Before you type, you see [what you opened last](account.md#personal-search-history).

On a phone the magnifier opens the search. The arrow beside the title leads back. Choose another website, help and **Report a problem** under **More**.

## See all websites at once

The dashboard lists your websites under **Websites**. **Services** turns them into a table with one row per website and one column per service. Site Audit shows the health score and its change since the previous run. The other columns show keywords in the top ten, the share of AI answers naming you, pages that need work, referring domains and finished reports. The AI share covers the 30 days ending on the last measurement. Drafts and deleted reports are excluded.

Below each figure you see running and queued jobs and unresolved issues. A successful retry clears the corresponding failure here. The original job stays in the history. A click opens exactly those jobs. A dash means there is no value. Point at it for the reason or open the area. **Needs you** and **In progress** filter the websites.

## Work on a finding

1. Open a finding in **Site Audit**. It names the reason, the affected pages and the correction.
2. Choose **Create work package**. The original evidence stays with the work package, even after the crawl details expire.
3. Correct the page in your own system and choose **Mark as applied**.
4. Choose **Start recheck**. The result compares the same page with the same settings. A missing measurement never counts as a fix.

The percentage in the overview is the share of checked pages without an error. Warnings can remain at 100%. Under **Crawls** you compare two runs. **Structured data** lists missing or conflicting fields for six common formats. These notices do not affect the percentage and do not decide whether Google shows a rich result.

## Check exported HTML files

Choose **New crawl** and **Upload HTML files** to check pages before they go live. Select a single homepage or a folder with `index.html`.

- One check takes up to 25 pages, 512 KiB per page and 4 MiB in total.
- The app allows ten seconds to read the HTML files. If that takes too long, select fewer pages. Each folder counts as one import. Folders and [knowledge files](mcp-knowledge.md#send-a-file) share a limit of six imports per minute per person and per organization. If the import is busy, try again in five seconds.
- **Choose paths before reading files** limits a larger folder. Separate paths with commas and use a trailing star for everything below, for example `/shop/*`. The homepage always stays selected.
- Scripts never run. An export cannot show HTTP status or redirects, and a file that is missing in the export proves no broken link.

Use the same selection for a recheck.

## Connect your data

- **Overview → Search** connects Search Console and Google Analytics. Choose **Connect with Google** and sign in once. Back in the app the window shows the matching property of both services, and **Connect** takes them over. If a tick is missing, it says so and catches up on that one alone. You can leave out a service or choose another property.
- Open **Overview → Visitors → Set up monitoring**. If your installation offers [measurement through Connect](connect.md#measure-visitors-with-connect), it is preselected for new sources. Check the domain and data location before confirming. This works even on `localhost`. In this case, the remaining sources appear under **Other options**. Depending on your setup, you can measure on your own server or connect Umami, Google Analytics, Matomo, Plausible or Cloudflare Web Analytics.
- **Settings → Organization → Connections** lists all accounts with their last successful fetch. **Connect** and **Fix** open the window of the service in place. If several websites are possible, it first asks which one.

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

## Follow the plan

**Action Center → Plan** opens on the **Board** by default. Its five columns are **For review**, **Planned**, **In progress**, **Go live** and **Completed**. Scroll in a column to load more cards. On a narrow screen, choose a column under **Section of the plan**.

- Choose a card to open its task. The way back leads to the same card.
- Choose **Start agent** or drag the card to **In progress** to review the price. Choose **Review result** or drag the card to **Completed** to review the result. Both steps need your confirmation.
- Switch between **Board** and **List** beside the tabs. Your browser remembers the choice. A link to the list or to a task opens the list with the selected task beside it, if any.

## Review websites and jobs

In **Settings → Website → Keywords and tracking**, choose the device, location, depth and up to 100 excluded words. Research uses these exclusions unless you supply your own. Existing measurements stay as they are.

Under **General**, managers with access to the whole organization can use **Correct domain** on an empty website. Private chats and chat receipts prevent a correction. The receipt stays when you delete a paid chat. A correction removes access and purchasing rights for connected apps on that website. To move a website, add a new one and transfer keywords by export and import.

Website handover and permanent deletion must wait until all chat charges are settled.

Choose the previous period or the previous year in the overview. For Search Console, you can compare up to 90 days with the previous year. Missing comparisons stay blank. Exports keep missing measurements blank and measured zeros as zeros. Under **Visitors**, export all delivered rows of the selected table or the pages in the behavior section. Search exports every match for your filters. Google supplies at most 50,000 rows per day and search type.

Under **Services**, each status opens the matching jobs from the last 30 days. A warning beside a value means “Partially delivered”. Hover over a dash to see why a value is missing. Under **Websites**, the selected period determines which completed agent runs you see. Runs still in progress or waiting for you count even if they started earlier. Select a count to see the runs.

In **All jobs**, filter by connection or your own agent and bookmark the address. When you open agent runs from the dashboard, changing the status keeps the list filtered to agents. The organization and website filters also apply to **Planned** and its count of active schedules.

**View run** takes you to the result or the individual run. The receipt remains available separately. Select jobs and confirm cancellation. Sent requests are billed as agreed. For research you pay only for answers.

## Write down a task yourself

Choose **Create task** in the **Action Center**. Describe the change, select the page and choose who will do the work. For a single page, Crawl Foundry adds the title, clicks, position and open findings. An agent starts only after your approval.

Did you make the same change on several pages, such as two language versions? Select the first page. If you see a choice of assignees, choose **Myself**. Select **Add another page**. Enter one path such as `/pricing` or one full URL from the same website per line. Leave out query strings and fragments. Check the page count and choose **Create**. Once all the changes are live, choose **Mark as done**. With Google Search Console connected, you can compare the combined search clicks for up to 50 pages.

Under **Action Center → Impact**, the four Google Search figures cover the dates shown. The comparison uses as many days from the previous period. Gaps in the chart mean daily figures are missing. Google can still supply a total for the whole period.

## Report to clients

Under **Reports**, choose **Check coverage**. Each source ends on its last measured day. Create, review and share the report. Saved reports keep their figures and dates.

Select **Completed work** when creating a report to show tasks completed during the period and steps still open. The table gives each task’s number, subject and one affected page when known. It shows the latest comparable recheck and compares Google clicks for 28 days before and after the change when available. Costs, names and internal text stay private. Empty chapters of this kind are omitted from the report and PDF.

- Save chapters, order and design as a **Template** and start the next report from it. All websites of the organization can use it.
- Load a finished report as HTML, CSV, Excel or JSON, and as PDF if the operator enabled the [renderer](renderer.md).
- Send the report now or schedule it. Use your own mail server or, where available, [Connect](connect.md#customer-reports). Connect requires a verified public address and the recipient’s consent. Confirm new recipients proposed by an agent or program in the app.
- A deleted report stays in the trash for 30 days. Its links stop at once and work again after you restore it.

Under **Team and balance → Balance** you find [the monthly statement per client](billing-report.md).

## Next steps

- [Search and website chat](chat.md) covers shortcuts, access and costs.
- [Collect knowledge and check drafts](knowledge.md) against confirmed facts from your website.
- [Invite people and set roles](users.md), [limit spending](spending.md) and [top up the balance](payments.md).
- [Change your account](account.md), language and theme.
- [Connect an agent or your own program](mcp.md) with REST or MCP.
- [Look up an error code](errors.md).
