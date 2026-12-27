# Backlinks

Every purchase is one dated document. The pages read stored days only and never contact a supplier. The schemas live in `@crawlfoundry/contracts/backlinks`, the routes under `/api/v1/workspaces/{id}/backlinks`.

## Page

The page has three tabs: the overview, all links and the chances of the own website. The address holds the domain, its part, the list, its filters and the opened row. A closed list fills the page. An opened row stands beside it, on a phone in its place, and closing it brings back page, filters, order and scroll position.

- The four lists come from one query, `readTable`. `groups` counts how many rows each further filter leaves, with all other filters applied.
- A domain without a saved single link has `saved: null`. `/prices/links` prices up to 100 of them at once and creates no order.
- A list longer than one document is read in parts. `excerpt.rest` counts the extra pages with what the strongest link per domain and single fetches add. A file reads those pages too.
- The head exports the shown list: the four lists, missing domains, lost domains and own pages. Every file and every copy passes the check in `checkExport` first. Missing domains need the release of the newest comparison with every competitor they are compared with (`data.link_gap_export`). Programs read them as `competitors.link_gaps`.

## One list from three sources

For the own website the list of domains shows each referring domain once, keyed by its registrable domain in lower case and without `www.`.

| Source   | Origin                                                            | Supplies                                       |
| -------- | ----------------------------------------------------------------- | ---------------------------------------------- |
| `links`  | Purchased link database                                           | Authority, link count, first and last sighting |
| `search` | The files of the Search Console link report, imported by a person | Link count if `links` has none, sightings      |
| `visits` | Referrers of the connected analytics source                       | Visits                                         |

- Counts of different sources are never added. The row names the source of its link count and of both dates.
- `lost` comes only from `links`. A later sighting in another source makes the row a `conflict`, in the list of domains `unclear`.
- Search engines, social networks, mail and assistants bring visits but are no backlinks and stay out of `visits`.
- Search Console has no interface for link lists. Each import is one dated state of the own website. A second import for the same day replaces only the file types supplied. Restore a deleted import before adding files for that day.

## Figures

- The supplier rank from 0 to 1000 becomes an authority from 0 to 100. Rank 0 means unknown, never the weakest value.
- The link strength weighs strength (40%), quality (25%), momentum (20%) and diversity (15%). A part without data stays out and the others share its weight. `thresholds` in [`backlinks-analysis.ts`](../packages/core/src/backlinks-analysis.ts) holds the limits.
- A domain is called strong from an authority of 60 on: in the histogram, the list, the lost domains, exports and the free check. `strongFrom` in the contract is this limit. The quality part of the link strength counts referring domains from 40 on, the alert about lost domains from 30 on. No text calls those strong.
- The change of the link strength compares two complete calculations. The earlier check takes its growth from the period before it. If one of the two lacks a figure the other one has, no change is shown.
- A missing row in a partial list proves no loss. Only complete lists of the same domain are compared.

## Marks

A person marks a referring domain as important or ignored and can add a note. The mark belongs to the website and stays when a newer list arrives.

## Free link check

`linkCheckService` checks whether saved links still stand. The own crawler opens the linking pages through the same protected fetch service as every audit. It follows robots.txt and buys nothing.

| Result        | Meaning                                                                      |
| ------------- | ---------------------------------------------------------------------------- |
| `present`     | The link stands as saved                                                     |
| `changed`     | It now has another target, another text or another follow attribute          |
| `gone`        | The page was read without the link, or it answers 404 or 410                 |
| `unreachable` | The page could not be judged. The reason is stored and proves nothing at all |

- Only links of the newest saved list can be checked. Nobody can name a page freely.
- One check runs per website, with at most 500 links. A website checks at most 1,000 links a day. The newest twenty checks stay.
- A host gets one request at a time with a pause of five seconds, across all websites of the installation.
- A page that fails for a moment is tried three times, ten minutes apart. A check ends after 24 hours at the latest.
- Saved addresses have no query. A script such as `thread.php` is therefore another page without it, so a missing link there counts as `unreachable` with the reason `incomplete`. An address that cannot be opened at all has the reason `address`.
- Rights are checked before every request. If the module closes, the check stops.

## Trash

Link lists of the own website, imports and link checks of other domains go into the trash for 30 days. Every view then acts as if they had never been fetched. A program brings them back through REST. A list in the trash is not reused, a new fetch costs again.

## Purchases

- A failed part stores one short code in `jobs.market_order.failure`, never a supplier answer. `marketFailureFamily` in the contract says who can fix it.
- One fetch consists of up to a dozen orders. They count against money budgets only, not against daily job counts or parallel slots, because they never reach the crawled host.
- A list can be saved while the agreement of its account does not allow to show it. `withheld` in the prices then names its module, never its rows, day, domains or cost. The dialog does not choose such a source, but it stays on sale: after a change of the account a new fetch can be the only way to the data. `data.domain_withheld` uses the time limits of `jobs.reusable_market` and names lists of this website only.
- Below `directStartCents` a purchase starts at once. From that amount on, a person confirms it first.
