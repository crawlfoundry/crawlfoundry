# Crawl Foundry

[Deutsch](docs/de/README.md) · [Contributing](CONTRIBUTING.md) · [Architecture](docs/adr/0001-audit.md)

Crawl Foundry checks static HTML, saves an issue with its original evidence and compares a manual correction against a new audit. The same observations are available through the web app, read-only REST and MCP. A local PostgreSQL database, pg-boss and a separate worker process the audit.

## Self-host with Docker

Follow the [installation guide](docs/installation.md) for a persistent server. Audits work with the base services. After setup you can enable [internal analytics with Umami](deploy/templates/tracking.md) and [keyword suggestions](docs/autocomplete.md) independently. Each adds one container. Connecting an existing Umami instance adds none. Direct suggestions send the confirmed query, country and language to Google.

## Check your own website

Use Node.js 24.15.0, Corepack and pnpm 10.19.0 on x64 Windows or Linux. For a persistent loopback development installation use an ordinary user account.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev:local
```

Open [Crawl Foundry](http://127.0.0.1:3101). The terminal shows the private path to the one-time setup code. Enter the code, choose an organization, create the owner account and select your own website or the example. Nothing runs until you confirm. The data directory is `CrawlFoundry/developer` under the local application data directory. Keep it private. Stop with Ctrl+C or `corepack pnpm dev:stop`. After a schema change, run `corepack pnpm dev:update` while stopped. It checks for outstanding jobs and creates a connection-disabled database copy inside the private development cluster before applying changes. It can reuse a verified idle database left by an interrupted local process. If interrupted after pausing, rerun the same update. Only a matching checkpoint and installation can resume. These copies share the original disk and are never automatically restored. Keep separate backups for data you rely on.

1. Choose **Add website** on the dashboard and enter your domain without a path. Choose **Audit website** and review the target organization and page limit.
2. Select a UTF-8 HTML homepage or a folder with `index.html`. Use only public pages. The limit is 25 files, 512 KiB per page and 4 MiB including the request envelope. Review the paths and confirm. The parser runs without executing scripts. No raw HTML goes into the job or audit tables.
3. Filter findings and open the affected page. Choose **Create work package**. Correct your original page yourself, mark the change as applied and recheck using the revised files. The original observation remains attached to the work package, including after the run details expire.
4. **Settings** controls site defaults, read access and operator diagnostics. A file import measures the exported content only. An absent target is a gap in coverage. HTTP status remains unknown. The [operator guide](docs/installation.md) explains the isolated HTTP path, client access, backups and recovery.

### Personal settings

Under **Account**, choose the language and theme for this browser. Signed-in members can also save a default for other sessions. Someone else signing in on the same device keeps their own preferences. Removing the default leaves the browser settings in place. If two people using the same account save different defaults at once, reload the current choice before trying again.

### Audit selected paths

When choosing a local export folder, enable **Choose paths before reading files**. Larger folders open the selector automatically. List paths separated by commas and use a trailing star for a prefix, for example `/shop/*`. Exclusions win. The homepage always stays selected. Narrow the selection further using the individual checkboxes and choose **Check selection**. Changing the filters selects all matches again.

Only selected files are read in this mode. A subset produces a partial audit even if all its links are present. Missing files cannot prove a broken link. Use the same selection and limits for a recheck. The upload still allows at most 25 pages, 512 KiB per page and 4 MiB including the request envelope.

Open **Crawls** to compare audits. Alongside the three most recent complete audits, an export site retains the two most recent partial audits. The comparison lists paths that were only checked once. A changed selection cannot prove a fix. For a saved issue, the baseline includes a private digest of the paths actually checked. It expires with the evidence. When an older baseline can no longer establish its scope, start with a new finding.

### Follow a finding

In **Site audit**, the percentage is the share of checked URLs without an error. Warnings can remain even at 100%. Open the first suggested rule to review the reason and the affected URLs. Select any rows on the current table page for a scoped CSV or local instructions. Search clicks appear only for unambiguous URLs in a connected report with its own date range.

**Links** groups repeated placements, counts referring pages across the run and highlights destinations with noindex or a different canonical. A hidden label is distinct from a missing one. HTML exports cannot establish HTTP status or redirects. Rule set 3 records malformed JSON-LD as a warning without retaining payloads. A skipped block cannot prove a correction. Unchanged version 2 rules remain comparable. Recheck old robots findings against a fresh baseline because the earlier parser could misread a preview directive.

The URL view keeps the crawl and the inventory filters in the address. It separates evidence, content, links, performance, structured data and history. On the newest crawl, **Performance** can request a matching page from connected tracking or Umami. This requires refresh permission and an exact path in the saved report. The action never substitutes site-wide values for a missing page. Use **Evidence and tasks** on the overview to reopen individual observations.

**Structured data** checks selected fields against a bounded local profile. The six reference formats are [Product](https://developers.google.com/search/docs/appearance/structured-data/product-snippet), [BreadcrumbList](https://developers.google.com/search/docs/appearance/structured-data/breadcrumb), [Event](https://developers.google.com/search/docs/appearance/structured-data/event), [Recipe](https://developers.google.com/search/docs/appearance/structured-data/recipe), [LocalBusiness](https://developers.google.com/search/docs/appearance/structured-data/local-business), [VideoObject](https://developers.google.com/search/docs/appearance/structured-data/video). Choose **Field notices**, open a URL and inspect the property, count and suggested change. Version 1 accepts explicit Schema.org contexts in JSON-LD, joins local identifiers and evaluates price and currency within the same offer. Ambiguous references, conflicting definitions and unreadable blocks can leave entries unchecked. The field checks store only fixed codes and counts. They do not decide search eligibility, affect the error rate or close a task. Older captures without this evidence remain unmeasured.

### Review activity and prepare a customer report

Under **Organization → Balance**, [set a daily limit or preview a monthly customer statement](docs/billing-report.md).

Owners and administrators can open **Organization → Activity**. Select a website, event type or search term. Open an audit, task or accepted keyword order to inspect the source. The CSV includes the loaded pages after a fresh access check. The activity list dates each action separately, including the decision on a work item.

Under **Reports**, filter by draft or finished report. For new reports, the creator and directory administrators can see the current display name while the original membership still covers the website. Other readers see the date. A return to the organization starts a new membership. A manager can see if the current version has been shared.

Select **Check coverage** and choose the period in the header. Each source ends on its own last measured day. Check the dates, gaps and cutoff time before creating a report. A new tracker needs a recorded page view and a matching report. Changing the period reads saved data only. Use **Fetch trend** under the relevant source to request missing data, including while preparing a new report. Saved drafts, finished reports and customer copies retain their figures and dates.

Before changing a website’s customer under **Customers** or in website settings, review the active team members who gain, retain or lose access. Potential recipients of future reports appear separately. An unnamed older assignment can make previous access uncertain. Moving the site revokes existing reader keys and report shares, stops daily refreshes and clears saved Google URL inspections.

**Completed work** is optional. It counts confirmations and the latest comparable recheck of each task by UTC date. Results from local HTML exports, isolated network checks and Google Search appear separately. Missing, expired and sample evidence stays out. Review individual tasks in the Action Center from the report editor. This section saves totals and text without paths, search queries or names. Review each version before sharing it with customers.

## Connect data in development

Open **Visitors** to set up Crawl Foundry tracking or connect an existing Umami, Google Analytics, Matomo, Plausible or Cloudflare Web Analytics account. Unconnected views can show labeled examples. A connected website only shows its own measurements. The site report keeps the website totals when you inspect field data for an individual page.

In **Organization → Settings → Connections**, manage Google accounts and check each assigned website. The list shows the latest successful retrieval, whether the first page view arrived and any setup issues. **Reload status** reads local records. Select a domain to manage its sources or a service to open its report. A Google property belongs to one website. A report saved before an account change stays marked until the first successful refresh.

**Fetch measurements** on the default dashboard period or in **Connections** lists accessible reports on the current page. Choose up to 20 connections. Each report is requested separately. Stopping skips the remaining reports. A failed request preserves the last successful measurement. The visible **Visitors** and **Google Search** tabs check for a new report every five minutes and every hour respectively, subject to current permissions. Closing the tab stops these browser requests.

To keep measuring without an open browser, open **Daily report** on a connected website with a successful measurement. Review the connection and choose **Enable daily report**. This optional server task is off by default. Visitors are scheduled at 00:30 UTC and Google Search at 09:20 UTC. The dialog also shows the next run in your time zone. Leave the app server, worker and any local tracking service running. Missed days collapse into one current report. If a running request is interrupted, the next automatic attempt is the next day. You can still fetch a report manually. Pause in the same dialog. Losing permission, disconnecting, replacing the account or restoring a backup requires new consent.

With an active Search Console property, open **Google index** in **Site Audit** or **Google Search**. In **Pages** or the affected URLs of a finding, **Choose URLs for Google index** shows saved results for the current selection. Opening an audit URL reads local history only. Choose **Open in Google index** to fill the form, then **Check index status** to request up to three public URLs. Each URL must be on the website and within the selected property. URLs with a query string, fragment or private path are rejected.

Use **Save to this website's inspection history** to keep the last two observations for up to 200 URLs. The default is off. History keeps the request time, status codes, last crawl time and matching canonical URLs. Filter by URL, status or change, compare observations and export the filtered rows. A failed single check preserves the previous result. Failed batches leave the entire history unchanged. Disconnecting, switching the property or restoring clears this history. A few checked URLs cannot establish site-wide coverage.

Choose a period on **Dashboard**, **Organization** or the trend in **Visitors** or **Google Search**. Opening a period reads stored measurements. An authorized website manager can explicitly request missing history for up to 480 days. On the dashboard the button applies to the listed sites in the current selection. The local cache is private to the connection, site and period. A newer source measurement marks an earlier result as stale. Providers may return a shorter history or no comparison.

In **Google Search**, open a query, a landing page or an observed pair to request its own trend. The server verifies the selected row in the stored report and applies the exact website filter. Changing a chart period leaves breakdowns, field data and events on their own dated snapshots. Reconnecting, removing the source or restoring the system invalidates these extra reads.

To run the optional tracker locally, use a trusted Umami 3.5.1 source directory with dependencies, a production standalone build and its static assets. Run the first command in a separate terminal before starting the website app. The tracker has a dedicated local database and a private identity under `CrawlFoundry/developer/monitoring`. Stop it with Ctrl+C or `corepack pnpm dev:tracking --stop`.

```sh
corepack pnpm dev:tracking /path/to/umami
corepack pnpm dev:local
```

For purchased SEO data use [DataForSEO](docs/market-supplier.md) with a workspace-bound account and price preview. Live purchasing is disabled until configured. Store the account under Settings → Instance → Providers. The demo never uses it.

Optional server configuration lives in the private `CrawlFoundry/developer` directory. Keep the files out of the repository. Restart the app after changes.

- `google.json` takes the OAuth web client fields `clientId`, `clientSecret` and a boolean `testing`. The local callback is `http://127.0.0.1:3101/api/v1/google/callback`. In organization settings, authorize the account. Select the corresponding property on the website. Search Console and Analytics have separate permissions.
- Use [domain overview](docs/domain-overview.md), the [operator catalogue](docs/market-library.md) and [backlinks](docs/backlinks.md) to inspect sources, changes and links. The [domain profile](docs/domain-profile.md) merges every fetch of a domain per customer.
- [Transfer a website](docs/site-transfer.md) and review access to approved HTML audits.
- [Welcome credit tests](docs/welcome-gifts.md) document the inactive sample rule.
- [Import market data](docs/market-import.md) for a domain or link comparison without starting a purchase.
- [Read market evidence with REST or MCP](docs/market-reader.md) using an explicitly scoped key.
- [Read daily search and visitor data and review counts](docs/measurement-reader.md) with separate REST and MCP grants.
- [Inspect an approved action plan](docs/agent-plans.md) and [cancel a running audit](docs/cancel-audit.md).
- [Reconcile an uncertain agent charge](docs/agent-reconciliation.md) as the installation operator.
- [Review ranking changes and demand](docs/rank-trends.md) and [inspect search result features](docs/rank-features.md).
- [How the server computes ranking summaries, tables and competitors](docs/rankings-read.md).
- [One competitor pool per website for rankings, the competitor analysis and keyword research](docs/competitors.md).
- [One definition of a period for every page and source: six steps in fixed days](docs/periods.md).
- [Try the payment simulator](docs/checkout.md) with a disposable test balance.
- [Ranking schedules](docs/ranking-schedules.md) explains one-time checks, recurring checks, end dates and cost ceilings.
- [Local rankings](docs/area-tracking.md) compares coverage by measurement point and device.
- [Review content](docs/content.md) with search and audit evidence.
- [Enable the optional offline Chromium renderer](docs/renderer.md) for JavaScript sites.
- Set `CF_AGENT_WORKER=1` when running `corepack pnpm dev:local` to start the Crawl Foundry agents of the Action Center. They call models through the OpenRouter setting under Settings → Instance → Providers and spend money. Without the switch no agent runs locally.
- [Authorize a public HTTPS audit](docs/public-https.md) and [isolate its network access](docs/https-egress.md).
- [Isolated HTTPS lab](docs/https-lab.md) documents time-limited test approvals for synthetic sites.
- [Search suggestions](docs/autocomplete.md) are optional. Set up direct Google web suggestions or your own gateway in `autocomplete.json`. A request requires confirmation. Saved terms work offline.
- [AI visibility and Prompt Explorer](docs/visibility.md) cover supported models, web search limits, price approvals and receipts for single or scheduled runs. Crawl Foundry charges no fee for local models. You can also record answers manually.

Keyword research can use saved rankings, configured competitors and observed Search Console queries. Enable **Include related terms** to see additional queries that led to the very same landing pages as matches for your search. The related tab only appears when stored Google data links the queries to a common URL. It shows each query’s figures for the shared page with the most impressions and identifies existing terms in the selected market, language and device. Saving a phrase does not turn impressions into search volume or an average position into a ranking. Paid purchases are disabled. The [order protocol](docs/adr/0002-keyword-orders.md) is exercised with local simulated services and real PostgreSQL transactions.

### Research an audited page

In **Keyword research**, select **View suggestions**. You can also start in the search performance view of the latest audited page under **Content**. Choose the entire website or one page. Only the exact page and query pairs in the saved Search Console report qualify for a URL. An empty view never substitutes totals for the whole website. A page title can start a search even without a Google measurement.

The list shows up to twelve unsaved terms by impressions. It checks the Google database for the selected country, language and device, without narrowing the original Search Console measurements to that market. Filter average positions from 8 to 20, open up to five searches together or save terms to a list. A check reads at most 100 candidates at a time. **Check more queries** continues from the next term. No provider request or purchase is made when selecting or saving these terms.

## Try a sample

Use Node.js 24.15.0 with Corepack and pnpm 10.19.0. Run as an ordinary user on x64 Windows or x64 Linux.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

Open [the local app](http://127.0.0.1:3100). Choose **Open demo** and select **garten.example**. Choose **Audit sample** and confirm with **Start audit**. The result appears automatically. Open **Jobs** to inspect the same result ID. Sign out and choose the reader profile to see the restricted view.

The demo binds to loopback. Anyone with local access can choose a sample profile. Use fictional data only. Ctrl+C stops the processes and removes the temporary database. Each start creates new identities and results.

### Try keyword requests for free

Use the explicit opt-in below with the existing web build. Open the local address printed in the terminal. The simulation uses a free port and the sample worker generates results locally. The €10 balance, prices and charges are fictional. There is no payment or external data request.

```sh
corepack pnpm demo --simulate-keywords
```

Add `--simulate-market` to try [market purchases](docs/market-supplier.md) with the same test balance. In **Domain overview** on **garten.example**, look up **shop.example**. Choose **Get domain data** and **Check price**. The domain snapshot costs up to €0.17 in test funds and is shared with competition. **Backlinks** offers a separate link snapshot for up to €0.09.

1. Choose **Open demo** and **garten.example**. In **Keyword database**, select **Add keywords**, enter a few sample terms and enable **Track position**. Preview and save the selection.
2. In **Rankings**, select those terms and choose **Get data** and **Check price**. The preview places no order. Choose **Confirm test request** for a single check.
3. If you started a single check, wait for it to finish. For a [schedule](docs/ranking-schedules.md), review a fresh quote and choose **Set up schedule**. Keep the suggested ceilings, save and choose **Run now** under **Planned**. Keep the demo running until the run shows as completed.

The simulation runs only in this temporary demo. Restarting clears all data and the test balance.

The separate [Connect test with two local installations](docs/connect-test.md) checks pairing, revocation and receipts after an interrupted charge.

## Reproduce the checks

```sh
corepack pnpm exec playwright install chromium firefox webkit
corepack pnpm verify
corepack pnpm test:restore
```

On machines with enough memory for two database and browser sessions, `corepack pnpm test:restore --parallel` runs the same upgrade checks two files at a time. The default runs one file at a time. Use `CF_TEST_PARALLEL=1` for the same option in the browser phase of `corepack pnpm verify`.

For the optional tracking integration, run `corepack pnpm test:tracking /path/to/umami` after building the app. It creates a separate disposable installation and checks consent, measured visits, field data, device breakdowns, reports and disconnection.

On Linux the browsers also need their system libraries. A missing database binary, browser or test dependency fails the corresponding command. The demo and the tests ignore external database URLs. See [the contributor guide](CONTRIBUTING.md) for individual checks.

The application uses the [GNU Affero General Public License, version 3](LICENSE).
