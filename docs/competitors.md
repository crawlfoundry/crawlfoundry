# Competitors

Each website keeps one competitor pool. Rankings, the competitor analysis and keyword research read and write the same entries. The schemas live in `@crawlfoundry/contracts/competitors`, the browser client in `apps/web/src/competitor-pool-api.ts`.

## Pool

A host appears once per website, in lower case and without `www.`. The own domain and its subdomains are never competitors.

- `confirmed`: chosen by a person, at most 10 per website. The service and the database both check the limit.
- `suggested`: found in result lists or named elsewhere. Platforms such as social networks and marketplaces are left out.
- `hidden`: dismissed. Discovery never brings the host back and the analysis does not suggest it.

Sources record who named a host: `tracking`, `analysis`, `research` or `manual`. A host keeps all of them. Removing a host makes it a suggestion again while tracked result lists still show it. Otherwise the entry is deleted.

After each measured day the worker refreshes the suggestions from the view with the most hosts, up to 40 hosts with at least two keywords. A suggestion that only `tracking` named leaves the pool when it drops out of the newest lists. Saving a domain analysis confirms its domain while there is room.

## Analysis

The analysis compares the own website with the confirmed pool on the rankings measurement of the selected period. It is free and makes no supplier call.

- Every figure reads the newest stored result list of each keyword. Manual and archived measurements without a list do not count.
- A host includes its subdomains.
- `entered` and `left` count only keywords measured at least twice in the period.
- AI overview, featured snippet and local pack are `null` while no list of the selection stored its element types.
- Topics come from tracked keywords. Without topics the answer also groups by list and by shared main term.

## Gaps and decisions

`competitorInsightService` compares the saved figures of the confirmed pool and lists keyword and link gaps. It buys nothing.

- A keyword gap is saved as a keyword, hidden, shown again or turned into a task of the Action Center. Hiding counts for the whole website and leaves saved lists as they are.
- Several competitors are confirmed or hidden in one step. If one of them is refused, none changes.
- A domain marked as ignored in the [link profile](backlinks.md#marks) also leaves the link gaps.

## Routes

All routes start with `/api/v1/workspaces/{id}/competitors` and need `X-Crawl-Session` and `X-Crawl-Access`. Reading needs the keyword module, changing needs edit access. Unknown and foreign websites answer alike.

| Method and path   | Answer                                                                          |
| ----------------- | ------------------------------------------------------------------------------- |
| `POST /pool/list` | One page of ten entries with the counts of all states                           |
| `PUT /pool`       | The saved entry. A full pool answers 409 `limit_reached`.                       |
| `DELETE /pool`    | The remaining entry or `null`. An unknown host answers 404.                     |
| `POST /analysis`  | Standing of every host, topics and AI citations                                 |
| `POST /duel`      | Two hosts of the pool or the own website against each other. Others answer 404. |
| `POST /prices`    | Maximum price per module, as a new quote would state it. Creates no offer.      |
