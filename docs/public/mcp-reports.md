# Reports through MCP and API

A [connected program](mcp.md) creates reports from stored data. It can write text, share a link and send mail when delivery is configured. You approve new addresses.

Creating, sharing and sending a report is free. A report never buys data.

## Client responses

With report read access, use `reports_get` with `view: answers` and `reportId`, or `GET /api/v1/sites/{siteId}/reports/{reportId}/answers`. The response lists the person, version, time and kind of response. REST includes question text. MCP returns `null` for the text to keep client questions out of models. The same applies to the organization's `reports.list` export. Only clients using their own accounts can [respond to a shared report](account.md).

## Ask like this

- "Create the monthly report for October with my logo, write a short summary for the client and send it to the usual recipients."
- "Did the client open the last report?"
- "Turn this report into a template with rankings and Google search only."

## Tools

Include `work` in `chapters` for **Completed work**. Set `rows: 24` to read the entire displayed table through REST or MCP. It lists tasks completed in the period and still open steps created by its end. Each row gives the task number, subject, one affected page and available results. Names, internal text and costs stay private. An empty chapter is omitted. You also need access to each task’s evidence. If access lapses, the saved chapter is hidden or sharing stops.

The work chapter compares Google clicks for each task over 28 days before and after the change. It shows a reason if either period is incomplete. Final results belong to the period when they became available. Clicks are never added across tasks because the same page can appear more than once.

| Tool            | What it does                                                                                                                                                                                                                                                                                                    | Right   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `reports_get`   | `list`, `templates` and `recipients`. One report with its words and figures (`content`), its `links`, `deliveries` and client access (`release`), one `template`. Before a new one `options` shows which chapters have data in a period, `preview` every figure with the usual recipients, `brand` the branding | `read`  |
| `reports_save`  | Creates a report, changes a draft or copies a report. Also saves templates and the branding of the website and proposes a branding from the website. Proposes or removes recipients                                                                                                                             | `write` |
| `reports_share` | Creates a public link, revokes links and ends client access                                                                                                                                                                                                                                                     | `write` |
| `reports_send`  | Sends a report now or later, calls a planned mail off, sets who gets scheduled reports                                                                                                                                                                                                                          | `write` |

Reports go to the trash with `items_delete` and come back with `items_restore`. Files such as PDF come from `exports_create`, regular reports from `schedules_save`.

Use `reports_save` with `action: copy` to copy a report, `suggest_brand` to propose branding or `reset_brand` to reset it. With `reports_share`, choose `action: end_client` to withdraw client access. Only a person can release it again.

## What a program can write

It chooses chapters, order, layout and theme and writes the introduction, headings, summaries and recommendations. Figures always come from Crawl Foundry and cannot be changed. A finished report only changes as a copy.

The automatic texts are written for your client. They address nobody directly, so they fit both a formal and an informal tone.

A chapter that stays empty is named in `missing` with its reason, in `options`, `preview` and after creating: nobody measured it, there is only one measurement to compare, nothing changed, or the chosen depth leaves it out. `search.previous` stands for figures without a comparison and `search.table` for a chapter without its table, because search terms and channels are only stored for periods that were read as a whole.

By default, clicks and visits are compared with the preceding period of equal length. Templates made from reports also keep your choice of a year-over-year comparison or no comparison. Scheduled monthly reports compare with the previous calendar month. A dash in the change column means the query, page or channel has no matching comparison. The figures are those of `search_performance`, `visitors`, `rankings_get` and `sites_overview` for the same days. `depth: changes` only shows figures that differ from the ones before.

Where the installation has no print service, a PDF is refused with `not_configured`. The report is available as HTML, CSV, XLSX and JSON.

### Email delivery

Check `way` in the preview, recipient list or delivery history. With `connect`, [Connect](connect.md#customer-reports) sends the link only after the recipient agrees. Your public installation address must be verified. With `smtp`, your own mail server takes precedence and you can include a note or PDF. In lists, `null` means delivery is unavailable.

When you schedule a single email by either method, the time is local to your browser. If the clocks skip that time, choose another time.

### Attach a PDF with your own mail server

Choose **Attach PDF** when creating the report, sending it later or choosing recipients for new editions. The option appears only when printing is available. You can revoke the link, but you cannot recall a PDF that has already been sent.

Set `pdf: true` on `reports_send` with `send` or `editions`, or in the corresponding REST request. Include it again with `confirm`. Changing this choice requires a new confirmation. Only `pdf: true` requires printing and fails with `not_configured` if printing is unavailable. For `editions`, omit `pdf` to keep the current setting or pass `pdf: false` to turn off attachments.

The link opens the version you shared. If you edit the report before dispatch, only the link goes out. The same applies if printing fails, sharing the file is restricted, the PDF exceeds 7 MB or the mail server rejects the message for its size. Removing one address before dispatch leaves the other approved recipients in place. Delivery history shows the reason for each address in `pdfFailure` (`print_failed`, `not_shared` or `too_large`). Revoking the link before dispatch stops the message. If delivery is uncertain, check with the recipient before sending again.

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

To withdraw a report from the client account, use `reports_share` with `action: end_client` or `DELETE /reports/{reportId}/release`. Only a person can release it again. Revoke a public link separately with `action: revoke`.

Active links come first. If you need to copy a link by hand, a message tells you. Revoking the link removes it from the copy field. Older links still show the original tables without row totals. If a link fails to load, retry on the page. After too many password attempts the page shows how long to wait.

A public link ends after 90 days unless you choose another time. Its address appears once, in the answer that creates it. Crawl Foundry does not store it and cannot show it again. Create a new link if it is lost. Only a person can open the client access of a report.

## Purchased data

A report may hold purchased data, such as measured rankings or backlinks. A program only sees it if your agreement with the data supplier covers connected programs. Without it these chapters are named in `missing` with the reason `not_shared`. They are also left out of new reports and files that a program creates, and it cannot create a public link for a report with such chapters. Reports made in the app stay complete.

With a valid supplier agreement for client reports, you can share paid rankings with the client of that website. New links are issued for that client. Share them only with that client. Each email address must also be approved and belong to someone with client access to the website. Access is checked again on opening. Older unassigned links to purchased data stay blocked. Summary figures must match the included chapters.

An edited introduction, an edited chapter or an **Own text** section may contain purchased figures. Custom titles and email notes also count as your own text, as does older text unless the saved report shows it was generated unchanged. If the report could use purchased data from that website during the reporting period, all of it must be covered by an agreement for that client. Anonymous links and email to other recipients are then blocked. Without such data you can share your own text freely. You can see refused deliveries in the delivery history, including immediate requests. The rules for signed-in clients stay the same.

Purchased backlinks only enter a report once the operator of the installation has cleared them for reports to clients, in the app too. Until then the reason is `not_shared`, and buying more changes nothing. After that the chapter shows the referring domains on the newest saved day of the period against the state before, with the biggest loss first.

New chapters also need the read right of the area their data comes from. Otherwise the reason is `no_right`.

Use `reports_site_read` for an export, `reports_site_delete` to delete a report and `reports_site_write` to restore it. For the team, `reports_organization_read` offers `view: team_list`, `team_templates` and `team_template`. With `reports_organization_write`, choose `action: team_create_template`, `team_update_template` or `team_restore_template`. Use `reports_organization_delete` to delete a team template.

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

- `reports_site_read` with `view: plan` and `reportId` reads `GET /reports/{reportId}/plan`.
- `view: schedule` and `reportId` read `GET /reports/{reportId}/schedule` for the schedule and the latest 50 editions with their periods, status and, when permitted, delivery status. Use `documentId` to open a finished edition.
- `view: shared` lists `GET /reports/shared` starting at `page: 1`. Use `view: shared_report` and the selected `key` for `GET /reports/shared/{key}`.
- `reports_send` with `action: cancel`, `reportId` and `deliveryId` cancels a planned delivery. It cannot recall mail already sent.
