# Reports through MCP and API

A [connected program](mcp.md) creates client reports from your stored data, writes the texts, shares them by link and sends them by mail. You decide who gets mail.

Creating, sharing and sending a report is free. A report never buys data.

## Ask like this

- "Create the monthly report for October with my logo, write a short summary for the client and send it to the usual recipients."
- "Did the client open the last report?"
- "Turn this report into a template with rankings and Google search only."

## Tools

The work chapter compares Google clicks for each task over 28 days before and after the change. It shows a reason if either period is incomplete. Final results belong to the period when they became available. Clicks are never added across tasks because the same page can appear more than once.

| Tool            | What it does                                                                                                                                                                                                                                                                                                    | Right   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `reports_get`   | `list`, `templates` and `recipients`. One report with its words and figures (`content`), its `links`, `deliveries` and client access (`release`), one `template`. Before a new one `options` shows which chapters have data in a period, `preview` every figure with the usual recipients, `brand` the branding | `read`  |
| `reports_save`  | Creates a report, changes a draft or copies a report. Also saves templates and the branding of the website and proposes a branding from the website. Proposes or removes recipients                                                                                                                             | `write` |
| `reports_share` | Creates a public link, revokes links and ends client access                                                                                                                                                                                                                                                     | `write` |
| `reports_send`  | Sends a report now or later, calls a planned mail off, sets who gets scheduled reports                                                                                                                                                                                                                          | `write` |

Reports go to the trash with `items_delete` and come back with `items_restore`. Files such as PDF come from `exports_create`, regular reports from `schedules_save`.

## What a program can write

It chooses chapters, order, layout and theme and writes the introduction, headings, summaries and recommendations. Figures always come from Crawl Foundry and cannot be changed. A finished report only changes as a copy.

The automatic texts are written for your client. They address nobody directly, so they fit both a formal and an informal tone.

A chapter that stays empty is named in `missing` with its reason, in `options`, `preview` and after creating: nobody measured it, there is only one measurement to compare, nothing changed, or the chosen depth leaves it out. `search.previous` stands for figures without a comparison and `search.table` for a chapter without its table, because search terms and channels are only stored for periods that were read as a whole.

Clicks and visits compare with the equally long period before, a scheduled monthly report with the calendar month before. The figures are those of `search_performance`, `visitors`, `rankings_get` and `sites_overview` for the same days. `depth: changes` only shows figures that differ from the ones before.

Where the installation has no print service, a PDF is refused with `not_configured`. The report is available as HTML, CSV, XLSX and JSON.

Without a period the report covers the last full month. Your branding is applied by itself. The default branding of all clients stays with people, a program only changes the one of its website.

Long charts show daily averages over measured days. Missing visit counts leave gaps. If the entire period lacks visits, the chart shows page views instead. Shortened tables show the number of rows displayed and the total. Copies retain branding and settings.

Scheduled editions keep the selected competitor. If it is gone, the chapter explains the switch to the most recently edited competitor.

## Sending needs two steps

`reports_save` manages addresses with `propose_recipients` and `remove_recipient`. The first call of `reports_send` with `send` for approved addresses sends nothing. It shows recipients, subject and report and returns a code in `confirm`. The program shows this to you and repeats the call with the code only after you agree. The code ends as soon as the report, the recipients or the text change.

Only confirmed addresses get mail. A new address waits until a person allows it once on the reports page. The answer holds the link to it.

If you name nobody, the report goes to the recipients of the last mail. Before the first mail it goes to the confirmed addresses, if there are at most five.

Report managers create links, send individual emails and choose recipients for recurring reports. Editors can set the schedule. Delivery stops if the person who saved the schedule loses editing access. No email goes out without a valid link.

If purchased data is restricted for the period, a summary can only repeat figures from visible chapters. Custom text, notes and next steps in the summary block sharing. The automatic summary can be shared when its figures and text can be verified against visible chapters.

**Editions** shows the delivery status and any reason for refusal. If email is not configured, an edition waits up to one day. If the outbox is full, scheduled emails retry automatically. Delivery history identifies pending and failed addresses. After a connection failure, retry in the same window. Reusing the confirmation returns the reason for a refusal and never sends a second email.

## Links

Active links come first. Older links still show the original tables without row totals. If a link fails to load, retry on the page. After too many password attempts the page shows how long to wait.

A public link ends after 90 days unless you choose another time. Its address appears once, in the answer that creates it. Crawl Foundry does not store it and cannot show it again. Create a new link if it is lost. Only a person can open the client access of a report.

## Purchased data

A report may hold purchased data, such as measured rankings or backlinks. A program only sees it if your agreement with the data supplier covers connected programs. Without it these chapters are named in `missing` with the reason `not_shared`. They are also left out of new reports and files that a program creates, and it cannot create a public link for a report with such chapters. Reports made in the app stay complete.

With a valid supplier agreement for client reports, you can share paid rankings with the client of that website. New links are issued for that client. Share them only with that client. Each email address must also be approved and belong to someone with client access to the website. Access is checked again on opening. Older unassigned links to purchased data stay blocked. Summary figures must match the included chapters.

An edited introduction, an edited chapter or an **Own text** section may contain purchased figures. Custom titles and email notes also count as your own text, as does older text unless the saved report shows it was generated unchanged. If the report could use purchased data from that website during the reporting period, all of it must be covered by an agreement for that client. Anonymous links and email to other recipients are then blocked. Without such data you can share your own text freely. You can see refused deliveries in the delivery history, including immediate requests. The rules for signed-in clients stay the same.

Purchased backlinks only enter a report once the operator of the installation has cleared them for reports to clients, in the app too. Until then the reason is `not_shared`, and buying more changes nothing. After that the chapter shows the referring domains on the newest saved day of the period against the state before, with the biggest loss first.

New chapters also need the read right of the area their data comes from. Otherwise the reason is `no_right`.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                                  | Content                                     |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `GET /reports`, `GET /reports/{reportId}`                                                             | List and read reports                       |
| `GET /reports/options`, `POST /reports/preview`                                                       | Chapters with data and a preview            |
| `POST /reports`, `PATCH /reports/{reportId}`, `POST /reports/{reportId}/copies`                       | Create, change a draft, copy                |
| `DELETE /reports/{reportId}`, `POST /reports/{reportId}/restore`                                      | 30 days of trash and back                   |
| `GET /reports/{reportId}/export`                                                                      | As PDF, HTML, CSV, Excel or JSON            |
| `GET` and `POST /reports/{reportId}/links`, `DELETE /reports/{reportId}/links/{linkId}`               | List, create and revoke public links        |
| `GET` and `DELETE /reports/{reportId}/release`                                                        | Read and end client access                  |
| `GET` and `POST /reports/{reportId}/deliveries`, `DELETE /reports/{reportId}/deliveries/{deliveryId}` | List and send mails, call a planned one off |
| `PUT /reports/{reportId}/editions`                                                                    | Who gets the scheduled editions             |
| `GET` and `POST /report-recipients`, `DELETE /report-recipients/{recipientId}`                        | List, propose and remove recipients         |
| `GET` and `POST /report-templates`, `GET` and `PATCH /report-templates/{templateId}`                  | List, create, read and change templates     |
| `GET`, `PATCH` and `DELETE /report-brand`, `POST /report-brand/suggestions`                           | Branding of the website and a proposal      |

`GET /reports` and `/report-templates` also exist below `/api/v1/organizations/{organizationId}`. Deleting and restoring templates works there.
