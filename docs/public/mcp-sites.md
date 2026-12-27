# Websites and news through MCP and API

These tools show a [connected program](mcp.md) around: which websites there are, how they are doing, what is new and what waits for you. Everything is free of charge.

## Ask like this

- "How are my websites doing, and what should I do next?"
- "What happened since yesterday?"
- "Add the website new-client.example."

## Tools

| Tool              | What it does                                                                                | Right   |
| ----------------- | ------------------------------------------------------------------------------------------- | ------- |
| `sites_list`      | Websites, clients and rights of the connection                                              | `read`  |
| `sites_overview`  | Figures of every area, with `next` as the most useful step and its link                     | `read`  |
| `project_context` | Brand, goals, rules and stored data of a website                                            | `read`  |
| `updates_list`    | `events` news since the last time, `notifications` messages, `approvals` what waits for you | `read`  |
| `sites_save`      | Add a website, rename a website or client                                                   | `write` |

`updates_list` returns a `mark`. Send it as `since` next time to go on exactly there. A program only sees news of areas it may read. `markRead` marks messages as read and needs `write`.

A key or sign-in at `/mcp` can cover selected websites, all current websites, or all current and future websites in one organization. You can combine individual websites with entire clients, including their future websites. Choosing all future websites also covers new clients and websites you take over. Older single-client connections and `/mcp/<client>` stay with their client.

Use `sites_list` or `GET /api/v1/sites` to see the websites and their clients. For a connection across clients, every other call stays within one client. If several websites are available, pass a domain or ID in `site` each time. Use the ID for a repeated domain. REST takes the ID in the website path or as the `site` query parameter on other paths.

Only a signed-in owner can change access. Set exceptions when connecting or switch a website or client off and back on later. The same key or sign-in keeps working. Switching to a selection immediately replaces the previous rules. The list shows why each website is included. You only see websites you can read. Only owners see the shared budget.

With future access, eligible websites return from the archive and after a transfer that was cancelled or ran out. A website from the trash stays off until you switch it on. An individual exclusion follows the website when it moves. A client exclusion covers that client’s new websites too. A website that moves away from an excluded client stays off as an individual exclusion. Both “all” choices follow moves between clients unless an exception applies. An individual selection ends on a move. A domain change or transfer out removes the website.

The budget covers only websites included when you confirmed it. Purchases for other websites ask for approval. Restoring access to a covered website keeps the original limits. After a transfer to another organization or a change of its domain, a website needs a new confirmation.

## REST paths

| Path below `/api/v1/sites/{siteId}` | Content                                            |
| ----------------------------------- | -------------------------------------------------- |
| `GET` and `PATCH` without more path | Name, client, areas and connections of a website   |
| `GET /overview`, `/context`         | Figures of every area, starting point for programs |

| Path below `/api/v1/organizations/{organizationId}` | Content                          |
| --------------------------------------------------- | -------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Add a website, change it         |
| `GET /customers`, `PATCH /customers/{customerId}`   | Show or rename the chosen client |
| `GET /events`, `/approvals`, `/notifications`       | News, open approvals, messages   |
| `POST /notifications/read`                          | Mark messages as read            |

`GET /api/v1/sites` lists the websites of the connection, `GET /api/v1/me` names client, rights, the budget left and the end of the key. `budget` is `null` when every purchase asks a person.
