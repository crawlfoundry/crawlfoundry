# Customer reports

A report is a frozen document (`kind: 'report'`). The server composes it from stored measurements of one website. Creating it fetches nothing and costs nothing. A chapter without a stored measurement is left out.

`composeReport` in [`report-compose.ts`](../packages/contracts/src/report-compose.ts) is the only place that builds a report. The preview in the browser, the create command, schedules and programs all use it with the readings of `reports.snapshot`. Whoever creates a report chooses chapters, order, look and words. The figures always come from the server. Editions created before keep their stored content.

## Period and chapters

- The period is the page's `periodWindow`: the chosen days up to yesterday (UTC) against the equally long period before. A source that ends earlier keeps the period and names its last day. Without stored visits or clicks the period in the app includes today, and until somebody chooses one it reaches back to the newest measurement.
- A source counts as current for 30 days after its newest measurement.
- `ReportChapter` in [`documents.ts`](../packages/contracts/src/documents.ts) lists the chapters. A chapter holds formatted figures, an optional table and chart and one next step, so a later change of a source never alters it.
- Depth `changes` keeps only chapters that describe changes, without tables. `full` shows up to ten rows.
- In change columns plus always means better. For positions it is the number of places gained.
- Rankings chapters read the [rankings read model](rankings-read.md). The local chapter needs an area measurement in the period.

## Link and delivery

- The public address is `/r/<id>#<secret>`. The server stores only the SHA-256 digest. Unknown, foreign and revoked links answer alike.
- `app.report_projection` builds the public copy and removes internal sources.
- Immediate delivery commits one link and one job per address together. The installation’s mail server takes precedence and allows notes and PDFs. Connect stores pending work on the delivery recipients. The worker checks the signed consent for this organization and domain, rechecks the live link and sends only the latest pending report after acceptance. See [Customer reports](public/connect.md#customer-reports).
- `reports.deliver` sends now or at a chosen time. The worker checks the rights, the report and every recipient again before a planned mail goes out and stores a reason when it does not.
- An address that a person enters in the app is confirmed with that. An address from any other channel waits in `app.report_recipient` until a person who manages the website allows it once. Nothing is sent before.
- A scheduled edition is composed by the worker with the current theme, depth and branding of its template. It creates its link for 90 days and its mails in the same transaction. A source without data says that the measurement is missing.

## Programs

- `app.report_view` answers a stored report for the channel of the caller. `data.report_group` names the kind of purchased data behind a chapter and `data.report_withheld` the kinds the channel may not show. A withheld section keeps its chapter and loses its words and figures. The summary counts all chapters and is withheld with any of them.
- Bought lists of linking domains enter a report only where the agreement covers the channel `report` for its client, in the app too. `data.report_links` reads them and says when some were held back. The server stores the origin of the links with each section, and no caller can set it. The app sends reports it composed in the browser. There a section only counts as the website's own when it shows nothing but an imported list of its day. `data.report_links_covered` checks again before a report leaves: bought sections against the lists of their period, sections without an origin against every bought list.
- `app.report_source` holds back the same kinds before a program creates a report, and every kind whose area the connection may not read. So a new report, its files and its link never carry more than the connection may show.
- Sending through a connection takes two calls. The code of the first one is a digest of everything the person saw, and the id of the delivery follows from it. The same code cannot send twice.
- The address of a link leaves the server once. The record of calls keeps no answers.

## Templates and trash

- Templates belong to the organization. They keep settings, introduction and texts, never figures. Owners, administrators and managers of all websites change them, everybody else who creates reports can start from one.
- Deleting moves a report or a template to the shared trash for 30 days. Links and client access end at once and work again after restoring. A schedule stays paused.

## Files

`reports.report` and `reports.list` are sources of the shared [export service](../packages/core/src/exports.ts). HTML and PDF show the same `ReportPage` as the app. The build writes it to `report/page.js` next to the web app, and a worker thread without environment variables turns the frozen content into one HTML file without scripts or foreign addresses. For a PDF the worker prints that file through the [renderer](public/renderer.md) in a browser of its own without a network. Without the renderer the other formats still work. CSV, Excel and JSON hold every value of the report. All files contain the public copy without internal source names, and their links expire.

## Branding

Each organization has one default. A website can override it completely. The contract refuses a main color below a contrast of 4.5 on white. Branding is frozen into the report when it is created.

`reportBrand.suggestBrand` reads the start page of the own website through the protected fetch service and proposes colors, type and logo. It never stores them. Only pictures of the same address in PNG, JPEG or WebP count as a logo.
