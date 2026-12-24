# Domain profile

A domain profile belongs to one organization, one customer and one domain. Every saved fetch enriches it. [ADR 0011](adr/0011-domain-profile.md) explains the decision.

## Observations

Each fetch stays a dated observation with module, market, day, source, rows, total and partial flag. Nothing is overwritten. Search modules count per market, link modules are worldwide. Three views follow from the observations.

- **Newest figures** carry the day of the measurement and the website that fetched it.
- **Time series** hold one value per day and figure, monthly histories one per month.
- **Merged lists** show each keyword, page, competitor, anchor, domain and link once with its first and last sighting. An entry is lost only when a complete list no longer contains it or the supplier names a loss date. In a partial list it is outside the latest sample.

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

## Retention

Figures and observations stay 36 months. Raw documents keep the ten newest lists per module, everything younger than six months and every list that still evidences work. A list of several documents stays or goes as a whole. Removing a raw document keeps its observation, figures and list entries.
