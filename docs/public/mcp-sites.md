# Websites and news through MCP and API

These tools show a [connected program](mcp.md) around: which websites there are, how they are doing, what is new and what waits for you. Everything is free of charge.

## Ask like this

- "How are my websites doing, and what should I do next?"
- "What happened since yesterday?"
- "Add the website new-client.example."

## Tools

| Tool              | What it does                                                                                | Right   |
| ----------------- | ------------------------------------------------------------------------------------------- | ------- |
| `sites_list`      | Websites, client and rights of the connection                                               | `read`  |
| `sites_overview`  | Figures of every area, with `next` as the most useful step and its link                     | `read`  |
| `project_context` | Brand, goals, rules and stored data of a website                                            | `read`  |
| `updates_list`    | `events` news since the last time, `notifications` messages, `approvals` what waits for you | `read`  |
| `sites_save`      | Add a website, rename a website or client                                                   | `write` |

`updates_list` returns a `mark`. Send it as `since` next time to go on exactly there. A program only sees news of areas it may read. `markRead` marks messages as read and needs `write`.

A new website belongs to the client of the connection. The program itself can use it once you add it under **Settings → Connected agents**. New clients, moving a website to another client, archiving and deleting stay in the app.

## REST paths

| Path below `/api/v1/sites/{siteId}` | Content                                            |
| ----------------------------------- | -------------------------------------------------- |
| `GET` and `PATCH` without more path | Name, client, areas and connections of a website   |
| `GET /overview`, `/context`         | Figures of every area, starting point for programs |

| Path below `/api/v1/organizations/{organizationId}` | Content                          |
| --------------------------------------------------- | -------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Add a website, change it         |
| `GET /customers`, `PATCH /customers/{customerId}`   | Client of the connection, rename |
| `GET /events`, `/approvals`, `/notifications`       | News, open approvals, messages   |
| `POST /notifications/read`                          | Mark messages as read            |

`GET /api/v1/sites` lists the websites of the connection, `GET /api/v1/me` names client, rights, the budget left and the end of the key. `budget` is `null` when every purchase asks a person.
