# Visitors and behavior through MCP and API

A [connected program](mcp.md) reads your visitor numbers, visits from AI services, conversions, web vitals and the behavior on single pages.

For Google Analytics, `visitors` can return `subjectToThresholding` in `summary` for an exact saved period and in `breakdown` and `events`. If true, at least one part of the report was subject to a privacy threshold. Some figures may be missing. An absent flag means unknown.

Everything here is free. There are only sums, never single visits or persons.

## Ask like this

- "Where did my visitors come from last month, and what changed?"
- "How many visits does ChatGPT bring me, and to which pages?"
- "On which pages do visitors click in vain?"
- "Which channel brings most goals per 100 visits, week by week?"
- "Count the newsletter sign-up as a goal and call it Newsletter."

## Tools

| Tool                        | What it does                                                                                                                                                                                                                                          | Right    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `visitors`                  | Totals, channels, pages, countries, events, AI services, goals, conversions, revenue, site search, web vitals and the connected source. `live` shows who is on the website right now, `behavior` how far visitors get and where clicks have no effect | `read`   |
| `visitors_sync`             | Reads new values, checks the counting code or measures web vitals of a page                                                                                                                                                                           | `run`    |
| `visitor_source_save`       | Link to connect, property, daily read and what counts as a goal                                                                                                                                                                                       | `write`  |
| `visitor_source_disconnect` | Disconnects the source and deletes the stored reports                                                                                                                                                                                                 | `delete` |

Not every source measures everything. Only Google Analytics knows conversions, revenue and site search, only the own counter knows behavior. What is missing stands in `missing` with the reason `not_delivered`. `next` there says what the source has instead. The view `ai` lists up to 50 pages, `withoutPage` counts the visits beyond them. Visitors of several days cannot be added up. So they exist only for periods that `visitors_sync` read as a whole. With `interval` a week or month with missing days says in `known` how many it counts, so its sum is not a drop.

## Goals

If an event is missing from a full list for the comparison period, its previous count is unknown. The visitor view shows a dash. Saved visitor counts show the time of collection. Unassigned traffic appears in country and device breakdowns from one percent.

A goal is an event that matters to you. Purchases and the events you marked as key events in Google Analytics count by themselves. With `visitor_source_save` and the action `goals` you count other events too, take one out or give it a name people understand. Nothing changes in Google Analytics, and no further permission from Google is needed.

The view `goals` of `visitors` returns goals, purchases, revenue and visits per day or week, each with the same days one period earlier, and the way from channel to first page. With `from` and `to` everything applies to a part of the period, with `channel` to one channel. `goal_pages` lists the first pages, `goal_events` the events. After a new choice `outdated` is `true` until `visitors_sync` has read the period again.

Google Analytics counts nothing for visitors who refuse consent, so all figures are minimums. Every time an event happens counts, also when Google counts it only once a visit.

## REST paths

All paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                        | Content                                       |
| ------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `GET /visitors/summary`, `/visitors/series`                                                 | Totals and course                             |
| `GET /visitors/breakdowns`, `/visitors/events`, `/visitors/pages/by-url`                    | Parts, events and one page                    |
| `GET /visitors/ai-visits`                                                                   | Visits from AI services                       |
| `GET /visitors/conversions`, `/visitors/ecommerce`, `/visitors/site-searches`               | Conversions, revenue and site search          |
| `GET /visitors/goals`, `/visitors/goals/pages`                                              | Goals, their course and first pages           |
| `GET` and `PATCH /visitors/goals/events`                                                    | Events, and which of them count as a goal     |
| `GET /visitors/live`                                                                        | Visitors right now                            |
| `GET /web-vitals`, `/web-vitals/pages`, `POST /web-vitals/runs`                             | Read web vitals and measure one page          |
| `GET /behavior`, `/behavior/pages/by-url`                                                   | Behavior on pages                             |
| `GET /visitor-sources`, `/visitor-sources/properties`, `POST /visitor-sources/connect-link` | Source, available properties, link to connect |
| `PATCH` and `DELETE /visitor-sources/{sourceId}`                                            | Change and disconnect the source              |
| `POST /visitor-sources/{sourceId}/runs`, `/visitor-sources/{sourceId}/verify`               | Read values and check the counting code       |
| `GET /visitors/export`                                                                      | As CSV, Excel or JSON                         |
