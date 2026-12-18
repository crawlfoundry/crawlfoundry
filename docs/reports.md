# Customer reports

German: [docs/de/berichte.md](de/berichte.md)

A customer report is a frozen document (`kind: 'report'`). The web app composes it from
stored measurements of one website. Nothing is fetched again, nothing costs money, and
a chapter without a stored measurement is left out.

## Page

- **Data status**: eight sources in 4 × 2 tiles (2 × 4 when narrow) with state (current up
  to 30 days, older, open), the date of the last stored measurement and one action (set up
  or measure) only when the source is not current. The board and the create dialog read
  the state from one function (`sourceStatus` in `reports-board.tsx`): the newer of the
  stored date and the newest chapter date.
- **Report list**: status (draft, sent, sending, not delivered, link only), opened (first
  view of a public link), recipients, 25 rows a page.
- Without reports the page shows **What the first report looks like** with a real preview.

## Create modal

Theme (SEO progress or agent work), depth (**Changes** or **Complete**), period (the
segments 7 T · 1 M · 3 M · 6 M · 12 M · 16 M), design (**Letter**, **Ledger**, **Cards**),
sources on/off and order, a note and delivery: **Send by e-mail** to up to five
recipients or **Link only**. A source without a chapter shows its price or **free** next to
**Measure** (rankings: the free price preview of all tracked keywords, other paid tools:
price in the tool). From 1280 px the preview is wide (E2), below that compact (E1). The
dialog fits the window, only the source list and the preview scroll.

The report period is exactly `periodWindow`: the chosen days up to yesterday (UTC),
compared with the equally long period before. A source whose days end earlier (Search
Console) keeps the period and names its last day as **Data until …**.

After creating, **Send regularly** first asks for the recipients of the editions, then
opens the shared schedule dialog with start and end date. Later, **Customer delivery** on a
report or a click on the recipients in the list opens the same flow: change recipients and note,
then the existing schedule with its end date. The position distribution shows a legend, values
and an axis, trends a value scale, so print and link read without hovering.

## Chapters

`ReportChapter` in `packages/contracts/src/documents.ts` lists 17 chapter keys. A chapter
holds formatted figures, an optional table (up to 6 columns and 25 rows), an optional
chart (area, bars or stack, up to 24 points) and one next step. Depth **Changes** keeps
only chapters that describe changes, three rows and no tables. **Complete** shows up to ten
rows. Change columns store a signed value where plus is better (positions: places gained)
and show as the product's delta chip.

Rankings chapters read the stored ranking read model: new and lost keywords in the top
100 (movers since the start of the period), own pages ranking for the same keyword
(cannibalization), special result elements (SERP overview) and six months of the position
distribution (timeline, stack chart with the product tones). **Local visibility** appears
only when Local Tracking stored an area measurement in the period, otherwise the chapter is
absent.

## Public link and delivery

- Link: `/r/<id>#<secret>`, the server stores only the SHA-256 digest. Expiry, revocation
  and a view counter (first and last view) come from `app.public_report_link`. Unknown,
  foreign and revoked links answer alike.
- E-mail: `POST /api/v1/workspaces/:id/report-delivery/send/:report` creates one link and
  queues one mail per recipient in the mail outbox in one transaction. Without a mail
  server nothing is stored (`unavailable`). `app.report_delivery` and
  `app.report_delivery_recipient` keep who received which link, the list reads the mail
  state from the outbox.
- Sender name and reply-to address of the branding go into every report mail
  (`app.mail_outbox.sender_name`, `reply_to`, migration `report_plan.sql`).
- Scheduled editions: `app.report_plan` keeps up to five recipients, a note and the
  installation origin per report. The worker composes each edition with the theme, depth
  and current branding of the template, then creates one link (90 days) and one mail per
  recipient through the same outbox in the edition's transaction. A part without data
  says **Measurement missing on the date**. Without a mail server the edition stays
  unsent. Members without the right to manage reports read an empty delivery state and
  plan.
- `app.report_projection` freezes chapter, table, chart, next step and branding into the
  public copy and strips internal sources.

## Branding

One default per organization (owner or admin) and an optional complete override per
website (members who manage the website). Agency name, initials, contact, footer, main and
accent color, font, two logos (PNG, JPEG or WebP data URL), sender name and reply-to
address. The main color must reach a contrast of 4.5 on white, checked by the contract on
the server. An accent too light for text only colors areas. Branding is frozen into the
report when it is created.

## Print

The report page prints on A4: the cover takes its own page, chapters, tables and charts
do not break. There is no server-side PDF: the local renderer is not built for print
documents, the browser's print to PDF stays the way to a file.
