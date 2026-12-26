# Domain profile

A domain profile belongs to one organization, one customer and one domain. Every saved fetch enriches it. [ADR 0011](adr/0011-domain-profile.md) explains the decision.

## Observations

Each fetch stays a dated observation with module, market, day, source, rows, total and partial flag. Nothing is overwritten. Search modules count per market, link modules are worldwide. Three views follow from the observations.

- **Newest figures** carry the day of the measurement and the website that fetched it.
- **Time series** hold one value per day and figure, monthly histories one per month.
- **Merged lists** show each keyword, page, competitor, anchor, domain and link once with its first and last sighting. An entry is lost only when a later complete list chosen the same way no longer contains it or the supplier names a loss date. Otherwise it is outside the latest sample. A missing backlink is never lost on its own. The order in which lists arrive makes no difference.

An address whose path may not be published keeps its row with the host alone and the mark `cut`. It never counts as the start page.

## Parts of a domain

A list fetched for one folder, one page or the bare host name is an observation with a `target_key`. It has its own document kinds, `targetReport` and `targetLinkReport`, and follows the rights of keyword research or backlinks. It adds no figures and no merged entries and never proves a loss. Each part keeps its own newest list. Deleting the link data of a day removes the link lists of its parts too.

The answer for a part names every saved list it may show, whether a new one is on offer and which lists are saved but closed. A closed list is named by module and day only, never by its rows. While the sale of a list is locked its price and button stay away, saved ones remain readable.

An unclear order of a part blocks a second purchase for the 30 days in which its receipt can still be found. Every other unclear order blocks it for good.

## Freshness and reuse

| Module                           | Fresh for      |
| -------------------------------- | -------------- |
| Market modules of the own domain | 14 days        |
| Market modules of other domains  | 30 days        |
| Link modules                     | 7 days         |
| Daily link series                | the same day   |
| Monthly histories                | the same month |

A fresh, permitted copy answers a request without a purchase. A stale monthly history buys only the months after the newest stored one. Two websites of one customer never buy the same module at the same time. The second request is refused or skipped and charges nothing.

Purchased data may be reused on another website of the customer only with a supplier approval for that website. API and MCP readers, reports and exports each need their own approval. A mixed list uses only permitted observations.

## States

A module is `ready`, `running`, `failed`, `cancelled` or `missing`. The newest order decides while it is open or if it ended after the newest copy. An open order past its deadline fails as `stalled`, an unconfirmed receipt as `unconfirmed`, so nothing waits forever. `ModuleState` and `moduleReasonFamily` in the [contract](../packages/contracts/src/domain-profile.ts) list every state and reason.

A page shows its full view only after its own fetch of the domain. Parts that other pages fetched appear as a hint and make the first fetch cheaper. A filtered competitor fetch for the pool is a module of its own and never counts as the full list. The keyword gap compares with the [confirmed pool](competitors.md#pool), otherwise with the domains a person chose.

## Where it appears

Backlinks and the competitor analysis read the profile. The keyword database fills empty volume, difficulty and intent from it, while measured values always win. The website overview shows the newest figures. The Action Center suggests work from it, for example keywords on page two, broken link targets and referring domains with a high spam score.

## Short answers

`domainInsightService` answers each view of the overview in short form: figures, change, the most important rows and the parts nobody fetched yet. It uses the calculations of the page itself, which live in `@crawlfoundry/contracts/domain-view`. Every answer names the day, the lists behind it and whether they are complete. An unknown value is `null` and never 0.

- New and lost keywords are listed only when both lists are complete. Otherwise the answer gives the reason.
- A new list of a whole domain asks for the keywords with the most traffic, like the lists of its parts. Older lists and waiting orders keep their order by position. The kept entries prove a loss only between two lists with the same order.
- Saving keywords takes a selection or everything a filter finds. It buys nothing.

## Trash

A manager can put a list the website fetched itself into the trash. All views then act as if it had never been fetched, and its figures are kept aside. Restoring brings both back. After 30 days the worker removes the list like any other deletion.

## Retention

Figures and observations stay 36 months. Raw documents keep the ten newest lists per module, everything younger than six months and every list that still evidences work. A list of several documents stays or goes as a whole. Removing a raw document keeps its observation, figures and list entries.
