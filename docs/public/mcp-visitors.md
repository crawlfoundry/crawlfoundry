# Visitors and behavior through MCP and API

A [connected program](mcp.md) reads your visitor numbers, visits from AI services, conversions, web vitals and the behavior on single pages.

For Google Analytics, `visitors` can return `subjectToThresholding` in `summary` for an exact saved period and in `breakdown` and `events`. If true, at least one part of the report was subject to a privacy threshold. Some figures may be missing. An absent flag means unknown.

Everything here is free. There are only sums, never single visits or persons.

For `summary`, `compare: previous` compares with the preceding period. Use `compare: year` against the previous year. Without stored figures, `missing` says `no_comparison`. `availableFrom` gives the first stored day when known. Visits and views can be added across days. Unique visitors require a report for the entire period.

## Ask like this

- "Where did my visitors come from last month, and what changed?"
- "How many visits does ChatGPT bring me, and to which pages?"
- "On which pages do visitors click in vain?"
- "Which channel brings most goals per 100 visits, week by week?"
- "Count the newsletter sign-up as a goal and call it Newsletter."

## Tools

| Tool                        | What it does                                                                                                                                                                                                                               | Right    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `visitors`                  | Totals, channels, pages, countries, events, AI services, goals, conversions, revenue, site search, web vitals and the connected source. `live` shows the current visitor count and `behavior` shows scroll depth and clicks with no effect | `read`   |
| `visitors_sync`             | Reads new values, checks the counting code or measures web vitals of a page                                                                                                                                                                | `run`    |
| `visitor_source_save`       | Link to connect, property, daily read and what counts as a goal                                                                                                                                                                            | `write`  |
| `visitor_source_disconnect` | Disconnects the source and deletes the stored reports                                                                                                                                                                                      | `delete` |

`visitor_source_save` with `action: connect` returns a setup link. For [measurement with Connect](connect.md#measure-visitors-with-connect), someone with permission to manage the website confirms external storage in the app. You handle visitor consent separately on the website.

**Before disconnecting**, save any reports you need. `visitor_source_disconnect` permanently deletes the local history. For Connect it also requests deletion of measurements on the tracking server. Remove the script from your website immediately. If Connect is unreachable, measurement may continue until the deletion request arrives.

`behavior` and `behavior_page` use stored click and scroll counts from the local tracker or Connect. When a program calls `live`, it does not refresh these counts from Connect. Use `visitors_sync` with `action: refresh` to update them.

Only Google Analytics provides conversions, revenue and site search. The `missing` field lists unavailable figures with the reason `not_delivered`. Check `next` for what the source provides instead. The `ai` view lists up to 50 pages. `withoutPage` counts the remaining visits. Daily visitor counts cannot be added together, so visitor totals are available only for periods that `visitors_sync` fetched as a whole. With `interval`, check `known` for the number of days covered before interpreting a lower weekly or monthly total.

Use `visitor_source_save` with `action: change` and `sourceId` to change the source (`PATCH /visitor-sources/{sourceId}`). Check `target`, `account` and `dailyFetch` before saving.

Use `visitors` with `view: site_search` for searches on the website, `web_vitals` for loading and interaction metrics or `web_vital_pages` for pages by `metric`. With `visitors_site_read`, use `view: series` for `GET /visitors/series` and `view: export` for `GET /visitors/export`.

## Goals

If an event is missing from a full list for the comparison period, its previous count is unknown. The visitor view shows a dash. Saved visitor counts show the time of collection. Unassigned traffic appears in country and device breakdowns from one percent.

A goal is an event that matters to you. Purchases and the events you marked as key events in Google Analytics count by themselves. With `visitor_source_save` and the action `goals` you count other events too, take one out or give it a name people understand. Nothing changes in Google Analytics, and no further permission from Google is needed.

The view `goals` of `visitors` returns goals, purchases, revenue and visits per day or week, each with the same days one period earlier, and the way from channel to first page. With `from` and `to` everything applies to a part of the period, with `channel` to one channel. `goal_pages` lists the first pages, `goal_events` the events. After a new choice `outdated` is `true` until `visitors_sync` has read the period again.

Crawl Foundry counts each event Google Analytics reports for these goals (Google Analytics metric `eventCount`). Multiple events in the same visit can count more than once. The totals do not tell you which visitors gave consent.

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
