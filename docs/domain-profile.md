# Domain profile

[Deutsch](de/domain-profil.md)

Each domain profile belongs to one organization and one customer. Authorized users can view their own website’s measurements in the self-hosted app. Free imports and verified examples remain available under the usual workspace permissions.

Reusing purchased data on another website of the same customer requires current supplier approval for that website. The check applies to stored copies, monthly figures and merged lists as well. A mixed list uses only permitted observations. External API and MCP access require approval for the individual reader grant. Reports and built-in exports require separate approval for their recipients. A public link cannot identify a licensed recipient. The original purchase receipt remains available to authorized operators.

## What a fetch keeps

Each saved fetch stays a dated observation: module, market, day, source, number of rows, total, partial flag and, for people who manage the website, the charged amount. Nothing is overwritten. Search modules count per market, link modules come from the worldwide index.

From the observations the profile derives three views:

- **Newest figures.** Every figure shows its newest value with the day it was measured and the website that fetched it.
- **Time series.** One value per day and figure. Monthly histories add one value per month, daily link series one per day.
- **Merged lists.** Keywords, pages, organic competitors, keyword gaps, anchors, referring domains, linked pages and links each appear once with their first and last sighting. An entry is **lost** only when a complete list no longer contains it or the provider names a loss date. An entry missing from a partial list is **outside the latest sample**.

## Freshness and reuse

A module is bought again only when its saved copy is too old:

| Module                           | Fresh for      |
| -------------------------------- | -------------- |
| Market modules of the own domain | 14 days        |
| Market modules of other domains  | 30 days        |
| Link modules                     | 7 days         |
| Daily link series                | the same day   |
| Monthly histories                | the same month |

A fresh, permitted copy answers the request without a new purchase. A refresh on the same website on the same day returns the copy bought that day.

A stale monthly history buys only the months after the newest stored month. The preview shows the smaller number of months and the price before you agree. The history then reads all stored months together, the newest fetch of a month wins. Two websites of one customer never buy the same module at the same time: while one order is open or a copy from the same day exists, a second purchase is refused or skipped and charges nothing.

## Organic competitors

Organic competitors of the own domain become suggestions in the competitor pool of every website of the customer with that domain. A dismissed host stays hidden. **Organic competitors** can also ask only for the domains of the pool, at most ten. Such a filtered fetch is a separate module and never counts as the full list.

## Where the profile shows up

- **Backlinks** reads the link modules of the profile. **Earlier checks** are states of the profile, one per domain and day.
- **Competitor analysis** reads the newest module per domain from the profile.
- **Keyword database** fills empty volume, difficulty, intent and search page types from the profile with their day. Measured values always win.
- **Dashboard** shows a **Domain profile** tile with the newest figures of the own domain and their day.
- **Action center** suggests work from the profile: keywords on positions 4 to 10 and on page two, top-ten results pushed down by search page elements (traffic at risk), results whose link strength lies below the search page average, broken link targets and referring domains with a spam score of 60 or more.

## Module states and own fetches

Every module of a domain has one state: **ready** (a saved copy, possibly partial), **running** (an accepted order within its claim deadline plus one worker lease), **failed** with a reason, or **missing** with a price. An open order past its deadline ends as failed **stalled**, an unconfirmed receipt as **unconfirmed**, so nothing waits forever. Refusals of the supplier's account check are **balance**, **rates**, **tariff**, **account** and **busy**. Account checks are paced to five per minute and retried after a rate limit.

A surface (**Domain overview**, **Backlinks**, **Competitor analysis**, **Keyword research**) shows its full view only after its own fetch of the domain. Parts other surfaces brought into the profile stay a hint on its start view and make the first fetch cheaper. The keyword gap compares with the confirmed competitor pool, else with the domains the person chose, else it says that none is chosen.

Lists page on the server, 20 rows by default, sortable by the figures of their kind and searchable in the key. Trends answer the finest series in the period (day, month or fetch). A period shorter than every series answers the last two values and says so.

## Retention

Figures and observations stay 36 months. Raw documents keep the ten newest per module and everything younger than six months. Older raw documents are removed. Their observation, figures and list entries stay. A document that still evidences work in the action center stays as well.
