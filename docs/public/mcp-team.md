# Spending and activity through MCP and API

A [connected program](mcp.md) tells you what your websites have cost and who did what and when. It only sees the websites of the connection. Everything here only reads and costs nothing.

Without permission to buy in the area of a job, its charge, reservation and supplier amount stay empty, including in exports. A total that includes such a job also stays empty. You still see how many jobs ran.

## Ask like this

- "What did garten.example cost this month, compared with the last one?"
- "Which crawls and measurements failed last week?"
- "Who can take this task?"

## Tools

| Tool            | Views                                                                                           | Right  |
| --------------- | ----------------------------------------------------------------------------------------------- | ------ |
| `team_spending` | `spending` sums and course, `purchases` single jobs, `balance`, `limits`, `invoices`, `billing` | `read` |
| `team_activity` | `days` by day, `timeline` one by one, `members` people with their websites                      | `read` |

- A connection with purchase rights can see the organization’s balance and limits. Invoices and monthly spending per member require access to the whole organization. Monthly spending leaves the name blank when it contains an email address.
- When you remove a website from a connection, its past reads and changes disappear from the program’s `/me/activity` view. The log in the app stays intact.
- The person behind the connection needs access to billing for spending, and the role admin or owner for the activity, as in the app.
- What a program changes is listed under the name of its connection, with the person whose access it uses. Your activity in the app shows the same. These entries come from the record of the connection, which is kept for 90 days.
- Activity lists omit email addresses and old or new settings. You manage limits, funds and people in the app.
- Amounts are cents in euros. `providerUsd` is what a data provider bills directly to your own account. It is `null` for purchases from the balance and through Connect, and for a connection without the right to buy.

Use `group=customer` to group spending by the current client of each accessible website. The group key is the client ID or `none`. In `view=limits`, `items` contains only organization and website limits. The separate `customers` list names a client by `customer` only if every website of that client is accessible. These limits are read-only.

Without purchase rights, the limits view omits monetary budgets and their usage for websites and clients. Limits on jobs and pages remain visible.

Downloads of spending and activity files check your current access to the organization and websites. If your role or access has changed, create a new file for the websites you can still see. Recreate files made before this check was introduced.

Choose `team_organization_read` with `view: spending_export` or `activity_export` for spending or activity. To export a list across the websites in scope, use `exports_organization_read` or `POST /exports` under the organization. Set `kind` to an organization export such as `team.spending` or `automation.runs`.

## The whole organization

Invoices, spending per member, modules, connected installations and pending closures require `team` read access. As the owner, select all websites without exceptions. If you select only current websites, this access ends when another website is added. The response is then `not_found`, as for an unknown target.

Use `team_spending` with `view: invoices` to list invoices. In `team_organization_read`, choose `view: invoice_file`, `member_spending`, `modules`, `installations` or `closures`. For a PDF, send `invoiceId`. Decode each `content` from Base64 and append the bytes in order. Pass `nextOffset` as `offset` until `nextOffset` is `null`.

### Monthly client bill

Use `team_spending` with `view: billing`, `customerId` and `month` such as `2026-04` (UTC). Each order stays with its original client even if you moved the website later. Omit `markupBps` to use the current saved markup. Pass `1250` for 12.5% or `0` for no markup. This only changes the calculation you see.

The connection needs `team` read access across the whole organization and purchase rights covering every cost. Market data requires both domains and backlinks. If any cost is hidden, the bill is unavailable. Each page shows the whole month's `baseCents` and `totalCents` after markup. Unpriced items and `undeliveredCents` are excluded. Use `page.next` as `cursor` for more items. If the connection or its permissions change, start again on the first page.

## REST paths

All paths are below `/api/v1/organizations/{organizationId}`.

| Path                                                  | Content                             |
| ----------------------------------------------------- | ----------------------------------- |
| `GET /spending`, `/spending/jobs`, `/spending/export` | Sums, single jobs, file             |
| `GET /spending/billing-report`                        | Monthly client bill                 |
| `GET /balance`, `/limits`, `/invoices`                | Balance, limits, invoices           |
| `GET /activity`, `/activity/days`, `/activity/export` | Entries, sums by day, file          |
| `GET /members`                                        | People with their role and websites |
| `GET /invoices/{invoiceId}/file`                      | Invoice PDF                         |
| `GET /spending/members`, `/active-modules`            | Spending per member, modules        |
| `GET /connected-installations`, `/pending-closures`   | Installations, closures             |
