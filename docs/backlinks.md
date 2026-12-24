# Backlinks

Every purchase is one dated document. The pages read stored days only and never contact a supplier. The schemas live in `@crawlfoundry/contracts/backlinks`, the routes under `/api/v1/workspaces/{id}/backlinks`.

## One list from three sources

The entry page shows each referring domain once, keyed by its registrable domain in lower case and without `www.`.

| Source   | Origin                                                            | Supplies                                       |
| -------- | ----------------------------------------------------------------- | ---------------------------------------------- |
| `links`  | Purchased link database                                           | Authority, link count, first and last sighting |
| `search` | The files of the Search Console link report, imported by a person | Link count if `links` has none, sightings      |
| `visits` | Referrers of the connected analytics source                       | Visits                                         |

- Counts of different sources are never added. The row names the source of its link count and of both dates.
- `lost` comes only from `links`. A later sighting in another source makes the row a `conflict`.
- Search engines, social networks, mail and assistants bring visits but are no backlinks and stay out of `visits`.
- Search Console has no interface for link lists. Each import is one dated state of the own website. A second import on the same day replaces the first.

## Figures

- The supplier rank from 0 to 1000 becomes an authority from 0 to 100. Rank 0 means unknown, never the weakest value.
- The link strength weighs strength (40%), quality (25%), momentum (20%) and diversity (15%). A part without data stays out and the others share its weight. `thresholds` in [`backlinks-analysis.ts`](../packages/core/src/backlinks-analysis.ts) holds the limits.
- A domain is called strong from an authority of 60 on: in the histogram, the list, the lost domains, exports and the free check. `strongFrom` in the contract is this limit. The quality part of the link strength counts referring domains from 40 on, the alert about lost domains from 30 on. No text calls those strong.
- The change of the link strength compares two complete calculations. The earlier check takes its growth from the period before it. If one of the two lacks a figure the other one has, no change is shown.
- A missing row in a partial list proves no loss. Only complete lists of the same domain are compared.

## Purchases

- A failed part stores one short code in `jobs.market_order.failure`, never a supplier answer. `marketFailureFamily` in the contract says who can fix it.
- One fetch consists of up to a dozen orders. They count against money budgets only, not against daily job counts or parallel slots, because they never reach the crawled host.
- A list can be saved while the agreement of its account does not allow to show it. `withheld` in the prices then names its module, never its rows, day, domains or cost. The dialog does not choose such a source, but it stays on sale: after a change of the account a new fetch can be the only way to the data. `data.domain_withheld` uses the time limits of `jobs.reusable_market` and names lists of this website only.
- Below `directStartCents` a purchase starts at once. From that amount on, a person confirms it first.
