# Rankings read model

The rankings pages read summaries, charts and keyword tables from the server. The browser receives one page of rows and never adds up all keywords itself. Every request covers one website, a period of up to 16 months and optional filters for device, market, language, location, list, topic, tracked keywords and a phrase search.

## What is stored

Every saved search result reading also creates a **ranking point**: one keyword, one UTC day, the organic position, the checked depth, the ranking URL and the SERP features. A later reading on the same day replaces the earlier one. Per keyword, data profile and day one measurement counts, the newest. When a supplier and a manual measurement fall on the same day, the newer one counts and the other one stays out of every sum. A point also keeps the search volume known at that time, from the keyword library or, failing that, from the newest volume that keyword research bought for the same phrase, market and language and the number of own pages among its results. Each point keeps its result list as narrow rows with host, URL and position. Competitor and URL histories therefore stay readable after full result lists move to the 400-day archive.

For each keyword the database also keeps its two newest measurements, so current states and the change since the previous measurement never read the full history. For each website, day and segment (device, market, language, location and topic), the database keeps **day sums**: measured keywords, ranked keywords, the position groups 1, 2–3, 4–10, 11–20, 21–30, 31–40, 41–50 and 51–100, not found, not checked deep enough and the volume sums. These sums update in the same transaction as the reading and follow a changed topic. From them it keeps the **state steps**: per day and segment the change of the state described below, so a chart reads the state of every day by adding up the steps. For each day and segment it also keeps **host sums** per competitor host: keywords, top 3, top 10, position and click sums. The worker computes them within about a minute after a measurement. Hosts below 0.5 % of the day's keywords are left out, the own website and fixed competitors never. Filters for lists, tracked keywords or a search read the points directly.

Supplier measurements stay visible only while the data profile that bought them is active, as on the keyword pages. Manual and imported measurements are always visible.

## The state of a day

Every tile, chart, competitor series and distribution uses one definition. The state of a day contains, for each keyword, its newest measurement up to and including that day, however old it is. A keyword counts from its first measurement on and keeps its last known position until the next measurement replaces it. A day therefore never drops to zero because only some keywords were measured on it. The last day of the chosen period is **current**, the last day of the equally long period before it is **previous**.

The keyword count is the number of **observed keywords** in the chosen segment: tracked keywords plus every keyword with a measurement. Measured keywords are the part of them that has a state. The table lists every observed keyword, also those without a measurement, and marks each row as measured, being measured (an open order) or never measured. Tiles and table count the same rows.

## How values are calculated

- **Visibility** compares the estimated clicks of all measured keywords with the clicks at position 1. Positions 1–10 follow the click curve of the keyword library. Lower positions and misses count as no click.
- **Visibility by search volume** weights each keyword with its search volume at measurement time. Keywords without a known volume are left out, and the number of keywords with a volume is shown with it. A few volumes would distort the share, so visibility is weighted only when at least 80 % of the measured keywords on the last day of the period have a volume. Otherwise it is the unweighted share over all measured keywords. One request decides once for the whole period, the previous period and every host, so a line never switches between both calculations. Competitors are weighted with the volume of each keyword like the own website, which then shows the same value as the tile.
- **Average position** includes ranked keywords only.
- **Not found** needs a check through position 100, also when Google ended its result list earlier and the provider proved it (docs/providers.md, "End of the result list"). A shallower check without a hit counts as **not checked deep enough** and never as a loss or a substitute rank.
- The summary compares each current measurement with the one before it. Tables and movers can also compare with the state when the period began, the newest measurement before its first day.
- **Changes** compare a measurement with the previous measurement of the same keyword, or with the state when the period began. Statuses are up, down, unchanged, new, lost, first measurement and unknown. **New** is a ranking without an earlier ranking, also at the very first measurement. A first measurement without a ranking is **first measurement**. A new ranking below the earlier check depth stays unknown.
- **Competitors** use the same state: on each day every host counts with the result list of each keyword's newest measurement up to that day. The own website shows the same visibility as the tile. With a list, tracked or search filter the server computes this from the result lists directly instead of the host sums. Measurements without a stored result list, such as archived positions, do not count. Up to ten fixed competitors per website always appear: the confirmed hosts of the competitor pool (docs/competitors.md). Own pages never count as competitors.
- **Stands out** marks a keyword that left the top 100 or the top 10, lost at least 10 positions, changed its ranking page, ranks with two or more own pages or with another page than its target page. Each row names every reason, the most important first.
- **Search Console** shows the average position from the newest imported Google Search data for the same query. It is shown next to the measured rank and never replaces it.

## Data depth

The same search result purchase keeps more than positions, at no extra cost per measurement. Every measurement stores the element types of the result page (AI overview, featured snippet, questions, local pack, images, videos, shopping and the other DataForSEO item types, 47 in all) as bits on its point, and the hosts behind AI overview sources, the featured snippet and the local pack, at most 20 per feature, in narrow rows like the result rows. The titles of the first 20 results stay in the reading as provider data. Page 1 of the newest measurement per keyword and data profile is kept compactly in order (type, position, title, URL, host, snippet cut to 300 characters) and is read as plain text only. Measurements stored before this carry no element types and no feature hosts: every read shows them as unknown, never as absent. The AI overview, featured snippet and local pack of older measurements still count from their stored state.

All reads use the selection of the keyword table (period, filters, column filters) and the state on the last day of the period:

- **Heatmap**: keyword × measurement day of the period, a page of the table at a time. With more days than columns (at most 60) the days split into equal groups, a cell shows the newest measurement of its group. "Not found" shows the checked depth, for example "> 10".
- **Search demand and clicks**: the summary sums the volume per position class (1–3, 4–10, 11–20, 21–100, not found) and counts keywords on 11–20 as close to the top 10. Estimated clicks per month are volume × click rate of the position (`basis.clickRates`, positions 11–100 count 0) and are an estimate. The timeline carries both for every day. The table adds cost per click from keyword data, estimated clicks and the element types.
- **Scatter**: position × volume of every measured keyword with a volume. Above 2,000 keywords the points merge into cells of position and volume.
- **Pages, directories, topics and lists**: keywords, average position, change against the earlier measurement, volume, estimated clicks and an exclusive distribution (1–3, 4–10, 11–20, 21–100, not found, beyond the depth). Directories include their host and reach up to three levels.
- **Cannibalization**: keywords with several own pages in their newest result list or a change of the ranking page between two measurements of the period, with the competing pages and the changes.
- **Competitors**: every foreign host of the newest result lists with shared keywords, ahead, behind, only the competitor found, top 3, top 10, average position, AI citations and snippets, and a grid keyword × fixed competitor.
- **Search results**: analyzed and unknown pages, own AI citations and snippets, element type changes between consecutive measurements, the share of each element type and who appears in AI overview, snippet and local pack (own, fixed competitor, other host, unknown).
- **Measurements**: the keywords of an order with delivered, missing or pending.

Feature hosts older than 400 days leave with the result rows. Page 1 keeps one row per keyword and data profile. Changes of the element types and of the ranking page between consecutive measurements are stored when they happen, per keyword and data view, so cannibalization and result page changes read only the changes of a period, not every measurement.

## Exports

The CSV export uses the same filters and sorting as the table and contains up to 10,000 keywords. The header `X-Crawl-Truncated` reports the total when more keywords match.

## Upgrades and limits

The upgrade fills points from stored readings and archived positions once. Archived positions have no result list, so they have no competitor rows or SERP features. Running the backfill again changes nothing. The upgrade to the state of a day fills missing volumes from keyword research, builds the state steps and computes the host sums of every stored day again within minutes.

Result rows older than 400 days fold into the host sums once and are then deleted, so competitor series stay readable for every older period. Points, day sums and the two newest measurements per keyword stay. They grow by one row per keyword and measured day, like the archive of positions. The raw readings keep their limits of 365 measurements and 400 days per keyword. The worker runs this maintenance every minute for at most about five seconds.
