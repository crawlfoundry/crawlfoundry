# Spending and activity through MCP and API

A [connected program](mcp.md) tells you what your websites have cost and who did what and when. It only sees the websites of the connection. Everything here only reads and costs nothing.

## Ask like this

- "What did garten.example cost this month, compared with the last one?"
- "Which crawls and measurements failed last week?"
- "Who can take this task?"

## Tools

| Tool            | Views                                                                                | Right  |
| --------------- | ------------------------------------------------------------------------------------ | ------ |
| `team_spending` | `spending` sums and course, `purchases` single jobs, `balance`, `limits`, `invoices` | `read` |
| `team_activity` | `days` by day, `timeline` one by one, `members` people with their websites           | `read` |

- Only a connection that may buy in at least one area sees the balance, the invoices and the limits of the whole organization. Otherwise `missing` names the reason `no_right`.
- The person behind the connection needs access to billing for spending, and the role admin or owner for the activity, as in the app.
- What a program changes is listed under the name of its connection, with the person whose access it uses. Your activity in the app shows the same. These entries come from the record of the connection, which is kept for 90 days.
- E-mail addresses and old or new values of settings are never part of an answer. You change limits, balance and people in the app, and you download invoices there as PDF.
- Amounts are cents in euros. `providerUsd` is what a data provider bills directly to your own account. It is `null` for purchases from the balance and through Connect, and for a connection without the right to buy.

## REST paths

All paths are below `/api/v1/organizations/{organizationId}`.

| Path                                                  | Content                             |
| ----------------------------------------------------- | ----------------------------------- |
| `GET /spending`, `/spending/jobs`, `/spending/export` | Sums, single jobs, file             |
| `GET /balance`, `/limits`, `/invoices`                | Balance, limits, invoices           |
| `GET /activity`, `/activity/days`, `/activity/export` | Entries, sums by day, file          |
| `GET /members`                                        | People with their role and websites |
