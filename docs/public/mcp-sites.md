# Websites and news through MCP and API

These tools show a [connected program](mcp.md) around: which websites there are, how they are doing, what is new and what waits for you. Everything is free of charge.

Read `sites_card` or `GET /api/v1/sites/{siteId}` first. To update that website, use `sites_site_write` with `action: update` or `PATCH /api/v1/sites/{siteId}`. With `sites_save`, choose `action: update` and specify `website`. To change `market` or `language`, send the current `revision`. If it changed, read the card again.

The `tracking` object sets defaults for new keywords. Send its own `revision`, `device` (`desktop`, `mobile` or `both`), `place` (up to 64 characters, such as `Munich,Bavaria,Germany`, or `null` for nationwide), `depth` (10 to 100 in steps of ten) and `excludeTerms` (up to 100 texts of 80 characters each). Saving starts no purchases. Existing measurements stay unchanged.

Neither `sites_save` with `action: update` nor `PATCH` changes the domain. For a different domain, add a new website. Review access and purchase permissions for the new website.

## Ask like this

- "How are my websites doing, and what should I do next?"
- "What happened since yesterday?"
- "Add the website new-client.example."

## Tools

| Tool                | What it does                                                                                | Right   |
| ------------------- | ------------------------------------------------------------------------------------------- | ------- |
| `sites_list`        | Websites, clients and rights of the connection                                              | `read`  |
| `sites_card`        | Check one website, its settings and connections                                             | `read`  |
| `sites_connections` | See which websites are connected and when each service last succeeded                       | `read`  |
| `sites_figures`     | Compare figures across the websites this connection can read                                | `read`  |
| `sites_overview`    | Figures of every area, with `next` as the most useful step and its link                     | `read`  |
| `project_context`   | Brand, goals, rules and stored data of a website                                            | `read`  |
| `updates_list`      | `events` news since the last time, `notifications` messages, `approvals` what waits for you | `read`  |
| `sites_save`        | Add a website, change defaults or rename a website or client                                | `write` |

Use `updates_list` with `view: events` for news from areas you can read. Send the returned `mark` as `since` next time. In `view: notifications`, `markRead: true` also requires `write`. `view: approvals` lists decisions waiting for a person.

With `kinds`, only matching events count toward the page size. Keep the same filter when you continue from a mark. In the unread list, `markRead` marks only the messages returned on that page.

Use `project_context` with `view: sources` for the preferred data sources and `view: purchases` to check what you can reuse for free. To rename a client, use `sites_save` with `action: update_client`, `customerId` and the new name in `client`.

A key or sign-in at `/mcp` can cover selected websites, all current websites, or all current and future websites in one organization. You can combine individual websites with entire clients, including their future websites. Choosing all future websites also covers new clients and websites you take over. Older single-client connections and `/mcp/<client>` stay with their client.

Use `project_context` with `view: search` or `GET /api/v1/sites/{siteId}/search`. Send `text` with 2 to 100 characters. `perKind` accepts 1 to 4. A search returns keywords, pages, tasks and reports within your access. Check `incomplete` for groups that timed out. The search leaves no history.

To page through matches, use `project_context` with `view: search_pages`, `text: "Rosen"` and `page: 1`. Optionally set `kind` to `keyword`, `page`, `task` or `report`. Without `kind` you get the same page number for each readable group. Each group returns up to eight matches in `items`. Stop when you reach `total` or page 10,000. If `total` exceeds 80,000 for a group, narrow your search.

Search requires `read` for `sites`. Keywords also require `keywords`, crawled pages both `keywords` and `content`, tasks `actions` and reports `reports`, each with `read`. Disabled modules and missing rights hide the affected groups. Search matches report titles and marks drafts. Reports in the trash stay hidden.

Use `sites_list` or `GET /api/v1/sites` to see the websites and their clients.

For the **Services** columns, look for `top10` in rankings, `answers_naming_brand` (percent) in AI visibility, `pages_to_improve` in content, `linking_domains` in backlinks and `ready_reports` in reports. Finished reports exclude drafts and items in the trash.

Use `sites_figures` or `GET /api/v1/organizations/{organizationId}/sites/figures` to compare up to ten websites per page. Choose `areas` and a period as in `sites_overview`. Use `limit` for a smaller page. Pass `page.next` as `cursor` until it is null. Each website and area gives a reason for missing figures. Check permissions for `no_right`, look for missing measurements for `not_measured`, and retry or shorten the period for `unavailable`. No new data is ordered.

For website calls, select the domain or ID in `site`. Use the ID for a repeated domain. REST takes `siteId` in the path. On other calls, use `?site=…` to select a client only where OpenAPI lists `site`. `sites_list`, `sites_figures` and the connection’s own records span the permitted clients. [Organization-wide calls](mcp-team.md) can require full access.

Only a signed-in owner can change access. Set exceptions when connecting or switch a website or client off and back on later. The same key or sign-in keeps working. Switching to a selection immediately replaces the previous rules. The list shows why each website is included. You only see websites you can read. Only owners see the shared budget.

With future access, eligible websites return from the archive and after a transfer that was cancelled or ran out. A website from the trash stays off until you switch it on. An individual exclusion follows the website when it moves. A client exclusion covers that client’s new websites too. A website that moves away from an excluded client stays off as an individual exclusion. Both “all” choices follow moves between clients unless an exception applies. An individual selection ends on a move. A domain change or transfer out removes the website.

The budget covers only websites included when you confirmed it. Purchases for other websites ask for approval. Restoring access to a covered website keeps the original limits. After a transfer to another organization or a change of its domain, a website needs a new confirmation.

With `sites_save`, choose `action: create` and `domain` to add a website. Check its access before continuing. `sites_organization_read` lists clients. `sites_organization_write` marks notifications as read.

Read `GET /data-sources` under the website. Use `sites_site_write` with `action: choose_source`, `kind` and `supplier`, or `PUT /data-sources`. Set `supplier` to `null` to restore the default.

## REST paths

| Path below `/api/v1/sites/{siteId}` | Content                                            |
| ----------------------------------- | -------------------------------------------------- |
| `GET` and `PATCH` without more path | Name, client, areas and connections of a website   |
| `GET /overview`, `/context`         | Figures of every area, starting point for programs |
| `GET /search?text=Rosen&perKind=2`  | Matches on this website                            |
| `GET /search/pages`                 | Matches by kind and page                           |
| `GET /data-sources`                 | Preferred sources for this website                 |
| `GET /context/purchases`            | Bought data, age and free reuse                    |

| Path below `/api/v1/organizations/{organizationId}` | Content                            |
| --------------------------------------------------- | ---------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Add a website, change it           |
| `GET /connection-overview`                          | Connections by service and website |
| `GET /customers`, `PATCH /customers/{customerId}`   | List clients or rename one         |
| `GET /events`, `/approvals`, `/notifications`       | News, open approvals, messages     |
| `POST /notifications/read`                          | Mark messages as read              |

## Your connection

- `sites_connection_read` or `GET /api/v1/me` shows rights, scope, remaining budget and expiry.
- `sites_my_records` with `view: activity` or `GET /api/v1/me/activity` shows changes and daily reads for the last 90 days. `view: budget` or `GET /api/v1/me/budget` shows `daily` and `budget`. A `null` budget grants no automatic purchases.
- `sites_connection_delete` or `DELETE /api/v1/me` requires `delete` for `sites`. It immediately revokes this connection.
