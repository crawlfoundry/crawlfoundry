# Local rankings through MCP and API

A [connected program](mcp.md) reads the grids that measure Google Search or Google Maps at many points of a town, and prepares new ones. Reading is free. A grid that a program adds is a draft and measures nothing until its price is confirmed. It can also measure a place now, after a preview of the price.

## Ask like this

- "In which part of Berlin are we hard to find, and who leads there?"
- "Did we improve on Google Maps since the last measurement?"
- "Show me where my shop is visible in Hamburg, on a grid of 5 by 5 points."
- "Set up a grid of 7 by 7 points around our shop for _garden shed_."

## Tools

| Tool               | What it does                                                                                                                                                                                                                                      | Right   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `local_get`        | `summary` per place, `timeline`, `measurements`, one `measurement` with its `points`, `competitors` and `compare`, saved `grids`, one `grid` and its `runs`                                                                                       | `read`  |
| `local_businesses` | Saved businesses, one of them with its grids, earlier searches and what they found. `places` finds the town a grid is laid over                                                                                                                   | `read`  |
| `local_save`       | `business_add` saves a business from its long Maps address, its CID or its Place ID, `business_change` changes it. `grid_add` saves a draft, `grid_change` changes a grid. `import` takes over an older grid of Google Search, not of Google Maps | `write` |
| `local_preview`    | Shows what one measurement of a `grid` or the `search` for a business costs, and [`profiles` and `reviews`](mcp-evaluations.md) of saved businesses. Buys nothing                                                                                 | `buy`   |

Use `research_ideas` with `towns` for stored search volume location codes. For search results or to load the location list use `local_businesses` with `places`.

With a business a grid measures Google Maps, without one the web results of the website. Changing a grid whose schedule runs stops this schedule until somebody confirms the new price. The answer says so with `stoppedSchedule`. While a measurement runs, `done` in `runs` counts the checks answered so far.

`averagePosition` counts only the points where you were found. It can rise when a point drops out, so `notFound` beside it says at how many points you were not found.

## Measure now

`local_preview` names the price before anything is bought. `purchases_confirm` orders exactly that within [the budget](mcp.md#budget-and-purchases) or asks you.

- `grid` measures a saved grid once, or a place you name. The purchase saves a new place as a grid. Every keyword counts at every point and for every device.
- `search` finds a business by name in one town, so it can be saved with `local_save`.
- A keyword measured at all points within the last day is reused for free. Measuring it again with `fresh` always needs the approval of a person.
- `maxCents` is the most it may cost. The preview then shows the largest grid within it.
- One place is measured once at a time. A measurement on its way stands in `running`.

The person who set up the connection has to manage the website. This holds for measuring as in the app.

The profile of a saved business on Google Maps and its [reviews](mcp-evaluations.md#reviews) are described on a page of their own.

## Missing data

A point where the business was not among the results is a finding and counts as not found. A point without an answer is a gap, counts nowhere and stands in `missing`. `not_shared` means that the agreement with the data supplier does not cover programs. It also marks measurements from the own supplier account that were bought before an update began to store which account paid.

## REST paths

All paths are below `/api/v1/sites/{siteId}/local`.

| Path                                                                                                    | Content                                                                 |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /summary`, `/timeline`                                                                             | State per place, course per keyword                                     |
| `GET /measurements`, `/measurements/{measurementId}`, `…/points`, `…/competitors`                       | Measurements with verdict, directions, points and leaders               |
| `GET /measurements/compare`                                                                             | Two measurements side by side                                           |
| `POST /measurements/preview`, `POST /business-searches/preview`                                         | Price of a measurement or a search now, then `POST /purchases` confirms |
| `POST /measurements`, `DELETE /measurements/{measurementId}` and `POST …/restore`                       | Import a measurement, trash and back                                    |
| `GET` and `POST /grids`, `GET`, `PATCH` and `DELETE /grids/{gridId}` and `POST …/restore`               | Grids                                                                   |
| `GET /grids/{gridId}/runs`                                                                              | Runs with progress and cost                                             |
| `GET` and `POST /businesses`, `GET`, `PATCH` and `DELETE /businesses/{businessId}` and `POST …/restore` | Businesses                                                              |
| `GET /business-searches`, `/business-searches/{searchId}`                                               | Earlier searches for businesses                                         |
| `GET /places`, `POST /places/refresh`                                                                   | Find a town, load the towns of a country                                |
| `GET /export`                                                                                           | A selection as a file                                                   |
