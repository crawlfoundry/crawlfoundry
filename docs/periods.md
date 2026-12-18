# Periods

Every page and every source uses one definition of a period. It lives in `packages/contracts/src/monitoring.ts` (`periodSteps`, `periodWindow`, `windowEnding`, `nearestStep`).

## The six steps

| Label | Days |
| ----- | ---- |
| 7 d   | 7    |
| 1 m   | 30   |
| 3 m   | 90   |
| 6 m   | 180  |
| 12 m  | 365  |
| 16 m  | 480  |

A step always counts fixed days back. There are no calendar months: one month is 30 days in February and in August alike. Days are UTC days.

## Window and comparison

- `periodWindow(step, now)` ends **yesterday**, the last complete day, and starts `step` days earlier.
- The comparison is the equally long window right before it.
- Every source report uses exactly this window: Search Console, Umami and the built-in tracking, GA4, Matomo, Plausible and Cloudflare. Visitors and Search Console therefore show the same dates. The running day is never part of a source report. Its figures appear only in the live tile of the visitor overview.
- Search Console delivers final days about three days late. The window stays the same. Those days are open (`availableTo` names the last delivered day): a chart ends its line there and names the days "Not delivered yet", a mark beside the card title says "Data up to" that day, and nothing is drawn or added as zero. The window before is read over the same number of delivered days, so the change stays fair.
- The one exception: measurements a website takes itself, such as ranking checks, local scans, content and competitor checks and imports, also show the running day. A measurement is a point in time, and a fresh result has to be visible at once. The start of their window is the same.
- A longer step than the stored report shows the stored days as partial coverage and loads the rest.

## Where the choice sits

The period is a segment bar in the page head, right before the actions. The Site Audit keeps it in its trend cards. Pages without figures that follow a period show none. The default is 1 m (Rankings: 3 m) and stays out of the address. An address of an older version opens the nearest step that is at least as long: 28 reads as 30, 60 and 84 as 90, `4w` as `1m` and `12w` as `3m`.

## Stored reports

Reports saved before this definition covered calendar months. They stay stored. A saved report only stands for its step when it covers exactly that many days, otherwise the window is loaded again (`period_days.sql`).

Reports saved while a source report still ended on the running day, or three days back for Search Console, also stay stored. They belong to the former end day and are loaded again on their own once the source has reported for the new window. Until then the page shows what is stored as partial coverage, never an empty card (`source_window_end.sql`).

GA4 counts days in the time zone of the property. For a property west of UTC, yesterday can still be running during the first hours of the UTC day.

## Dashboard and organization page

Both show the best stored coverage of the chosen window at once, per website and source: the report of the step itself, otherwise a longer stored report cut to the window (6 m from the stored 12 m), otherwise the longest shorter one as partial coverage. A report counts with its days inside the window that ends on the source's newest day, so an old report counts for less.

A missing or outdated report of the chosen step loads itself in the background: only for a connected source, only where the viewer may fetch, once per stored state, two websites at a time, and again after 20 seconds while the source is busy. Nothing of this is a paid request. Marks beside the card title say what is going on (loading, data from a date, older data, sum of daily visits, a failed load). Cards, tool row and columns stay the same on every step. Unique visitors exist only for an exactly stored window. A cut adds up daily visits and marks the card instead of renaming it.
