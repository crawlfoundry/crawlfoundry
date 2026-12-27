# Rankings read model

The rankings pages read summaries, charts and tables from the server. Every request covers one website, a period of up to 16 months and filters for device, market, language, location, list, topic, tracked keywords and a phrase. The browser receives one page of rows and never adds up all keywords itself.

## What is stored

- A **ranking point** holds one keyword on one UTC day: position, checked depth, ranking URL, features of the result page, the national search volume known at that time and the number of own pages. A manual point belongs to no data account and takes the volume bought for the customer of the website. The newest measurement of the day wins, also between supplier and manual measurements.
- An own volume or click price of a **keyword with a place** is true for that place only. Points, table and history skip it (`marketSql`, `data.rank_known_volume`, `data.rank_capture`) and use bought data or keyword research instead. Agents get no volume for it (`data.evidence_rankings`).
- The table, the result pages and the competitor lists name the source of a volume and a click price (`FigureSource`): the kind of the reading, the second supplier if it was that one, and the day. A figure found by keyword research says `research`, because that table keeps no supplier. The second supplier names no currency, so a click price never comes from it.
- **Day sums** hold measured and ranked keywords, position groups and volumes per website, day and segment (device, market, language, location, topic). They change in the same transaction as the reading.
- **State steps** hold the change of the state per day and segment, so a chart adds up steps instead of reading the history.
- **Host sums** hold keywords, top 3, top 10, positions and clicks per competitor host. The worker computes them within about a minute. A host needs at least two keywords and 0.5% of the day's keywords. The own website always counts. Fixed competitors keep their line.
- Each keyword also keeps its two newest measurements.

Filters for lists, tracked keywords or a phrase read the points directly. Supplier measurements stay visible only while the data profile that bought them is active.

## Unconfirmed losses

A measurement without the own website is not stored if the known position lies within its reach. It is held in `data.rank_doubt` and never reaches points, sums, states or alerts. Every read keeps the last position and adds `doubt`. While a case is `checking` or `open`, the keyword has no change and no status, so it counts neither as a winner nor as a loser, new or lost.

| State       | Meaning                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| `checking`  | The second measurement runs.                                                        |
| `open`      | One of the next regular measurements decides, without a second purchase.            |
| `shallow`   | Pages were missing before the position or the search was changed. Nothing is known. |
| `refuted`   | A newer position ended the case.                                                    |
| `confirmed` | The loss counts, with the time of the confirming measurement.                       |

The ordered depth comes first. If the known position lies deeper than the order checked, the measurement knows nothing about it: always `shallow`, never a case, a confirmation or a second measurement.

An order triggers at most one second measurement, in the transaction that settles it and within the confirmed maximum. If a schedule run is refused with `denied` because the money covers only the first measurement, the same date is tried exactly once more without the second one. It never confirms after its schedule run has ended. If a list ended early, a regular measurement confirms from the seventh calendar day (UTC) on. The same holds if every ordered page arrived, but with fewer organic results than the old position (`whole`), for example eight results on page 1 and an old position 9. No second measurement is bought then, because the same search shows the same list. A place without a readable owner never confirms.

## The state of a day

Every tile, chart and competitor line uses this definition. The state of a day contains the newest measurement of each keyword up to and including that day, however old it is. A day therefore never drops to zero because few keywords were measured on it. **Current** is the last day of the period, **previous** the last day of the equally long period before.

Tiles, charts, table and reports count the tracked keywords only. A keyword that was measured once without being tracked keeps its history and changes none of these figures. Tiles and table count the same rows and mark each keyword as measured, being measured or never measured.

Visibility and average position compare the keywords measured on both days (`comparison`, for programs `compared`), and the answer says how many those are. A keyword that joins later changes the state and never the difference.

## How values are calculated

- **Visibility** compares the estimated clicks of all measured keywords with the clicks at position 1. Positions 1 to 10 follow the click curve of the keyword library, everything below counts as no click.
- **Not found** needs a check through position 100 or a [proven end of the result list](providers.md#end-of-the-result-list). A shallower check without a hit is **not checked deep enough** and never a loss.
- **Changes** compare with the previous measurement of the same keyword or with the state when the period began. **New** is a ranking without an earlier one. A new ranking below the earlier check depth stays unknown.
- **Average position** includes ranked keywords only.
- **Competitors** use the same state and therefore the same visibility. Measurements without a stored result list do not count. The fixed competitors are the confirmed hosts of the [pool](competitors.md#pool).
- **Stands out** names every reason: left the top 10 or top 100, lost at least 10 positions, changed its page, ranks with several own pages or not with its target page.

### Visibility by search volume

Visibility is weighted by search volume only if at least 80% of the measured keywords on the last day of the period have a volume. Otherwise it is the unweighted share of all measured keywords. One request decides once for the whole period, the previous period and every host, so a line never switches between both calculations.

## Data depth

One purchase keeps more than positions, at no extra cost.

- The element types of the result page are stored as bits on the point. The hosts behind AI overview, featured snippet and local pack are stored as rows, at most 20 per feature.
- Page 1 of the newest measurement is kept in order with title, URL, host and a snippet of 300 characters. It is read as plain text only.
- Measurements stored before this carry neither. Every read shows them as unknown, never as absent.
- Heatmap, scatter, pages, topics, cannibalization, competitors and result page changes use the selection of the table and the state of the last day. Estimated clicks are volume × click rate and always an estimate.

## Losses

The tab Losses lists keywords whose state at the end of the period is worse than its beginning and has not recovered. It uses the comparison of the column Change. List, detail and the view `diagnosis` of `rankings_keywords` share one set of signals (`signalsOf`), so a person and a program read the same reasons. Lost links are read for one page at a time, so only the detail and `diagnosis` name them. They are always a weak signal and stand last.

Detail puts positions, competitors, page checks and result page elements of one keyword on one time axis. A page check or a measurement only proves its own day. What changed in between keeps both days and is drawn as a hatched span. Search Console is stored as sums of two periods, so its lane has two blocks and is open before them. The figures come from the loaded rows of all queries, otherwise from the stored report. A query without a row of its own is told apart from days without data and from a missing connection.

## Limits and retention

The CSV route contains up to 10,000 keywords. `X-Crawl-Truncated` reports the total if more match. The [export dialog](public/market-export.md) reads page by page.

Result rows older than 400 days fold into the host sums and are then deleted. Points, day sums and the two newest measurements stay. Raw readings keep 365 measurements and 400 days per keyword.
