# Customer reports

A report is a frozen document (`kind: 'report'`). The web app composes it from stored measurements of one website. Creating it fetches nothing and costs nothing. A chapter without a stored measurement is left out.

## Period and chapters

- The period is the page's `periodWindow`: the chosen days up to yesterday (UTC) against the equally long period before. A source that ends earlier keeps the period and names its last day.
- A source counts as current for 30 days after its newest measurement.
- `ReportChapter` in [`documents.ts`](../packages/contracts/src/documents.ts) lists the chapters. A chapter holds formatted figures, an optional table and chart and one next step, so a later change of a source never alters it.
- Depth `changes` keeps only chapters that describe changes, without tables. `full` shows up to ten rows.
- In change columns plus always means better. For positions it is the number of places gained.
- Rankings chapters read the [rankings read model](rankings-read.md). The local chapter needs an area measurement in the period.

## Link and delivery

- The public address is `/r/<id>#<secret>`. The server stores only the SHA-256 digest. Unknown, foreign and revoked links answer alike.
- `app.report_projection` builds the public copy and removes internal sources.
- Sending creates one link and one mail per recipient in the mail outbox within one transaction. Without a mail server nothing is stored and the answer is `unavailable`.
- A scheduled edition is composed by the worker with the current theme, depth and branding of its template. It creates its link for 90 days and its mails in the same transaction. A source without data says that the measurement is missing.

## Branding

Each organization has one default. A website can override it completely. The contract refuses a main color below a contrast of 4.5 on white. Branding is frozen into the report when it is created.

Printing and PDF use the browser. The server does not create PDF files.
