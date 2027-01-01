# Bulk checks, search trends and reviews through MCP and API

A [connected program](mcp.md) checks up to 1,000 domains and pages at once, reads the search interest of a phrase over several years and fetches the profile and the reviews of saved businesses. Every one of these is stored with the website, so nobody has to buy it twice.

## Ask like this

- "Here are 400 domains from our outreach list. Which have an authority above 30 and real visitors?"
- "When do people start to search for _garden shed_, and by when do our pages have to be online?"
- "Compare our Google Maps profile with the three saved competitors and draft answers to the open reviews."

## Tools

| Tool                                             | What it does                                                                                                   | Right   |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------- |
| `domains_preview` with `check`                   | Price of visitors, authority, referring domains, backlinks and spam score for up to 1,000 targets              | `buy`   |
| `domains_save` with `check`                      | Stores a check from figures of the last 30 days. Free                                                          | `write` |
| `domains_compare` with `checks` and `check`      | All checks, and one by its number, to sort and filter, with the median                                         | `read`  |
| `domains_compare` with `checked`                 | Every checked target once, with its newest figures, its lists and the day it was checked                       | `read`  |
| `domains_compare` with `candidates`              | Known domains worth a check: competitors, link partners, backlinks, keyword gaps, earlier checks, result pages | `read`  |
| `research_preview` with `trends`                 | Price of the monthly searches since 2019 for up to 700 phrases                                                 | `buy`   |
| `trends_get` with `list` and `one`               | Season, strongest months and when to prepare, and one phrase with its years and months                         | `read`  |
| `local_preview` with `profiles`                  | Price of the Google Maps profile of up to 20 saved businesses                                                  | `buy`   |
| `local_preview` with `reviews`                   | Price of the newest reviews of up to 10 saved businesses, in steps of 10 up to 500 each                        | `buy`   |
| `local_businesses` with `profiles` and `profile` | Profiles side by side, and one with categories, opening hours, rating, course and gaps                         | `read`  |
| `local_businesses` with `steps`                  | What to do next for a profile, with the comparison that explains it                                            | `read`  |
| `local_businesses` with `reviews`                | Stored reviews by stars, dates, words and missing answers                                                      | `read`  |

A preview buys nothing. `purchases_confirm` orders exactly what it showed, for at most the amount it named. Without a budget a person decides. If no data source is set up, the answer is [`not_configured`](errors.md#not_configured).

## What is used again for free

| Data                    | Free for |
| ----------------------- | -------- |
| Figures of a bulk check | 30 days  |
| Search trends           | 30 days  |
| Profiles and reviews    | 7 days   |

Buying them again earlier needs the approval of a person. `project_context` with the view `purchases` names the age of everything that was bought and until when it is current. If an answer gets lost, nothing is ordered a second time.

A program sees bought data only where the agreement with the data supplier covers it. A file is made only when everything in it may leave, otherwise the answer is `not_shared` ([export data](market-export.md)).

## Bulk checks

Every check has a number and may have a name. A target is a domain or a page with its whole address, the same one twice counts once. A second check pays only for figures nobody has yet. A target the source does not know keeps empty figures and is not bought again. All figures except the visitors need the module for backlinks.

Checks of the same name are one list. `checked` shows every target of all checks once, with the newest value of each figure. `measuredAt` is the day of the oldest value shown. Pass each address as a separate entry without line breaks. For `list`, copy the exact value of `lists[].name`. A name like `#1` stays separate from unnamed check 1. If both exist, select one of the returned values. `marked` names domains remembered for link building. `competitors_save` with `gap_links` and `flag: important` sets that.

`candidates` reads domains the website knows already, by `source`. `count` says how often the source names them, `measuredAt` when they were checked last. If the program may not read an area, `missing` gives the reason `no_right`.

## Season

If search counts for the same month disagree, the trend and average leave that month out. Without any reliable months, `average` is `null`.

`season` compares every month with the average month, which is 100. Months above 120 are strong. The season is `mild` from 130 and `strong` from 170. The middle value of all whole years counts, so a single event makes no season. With less than two whole years it says `unknown`.

`prepareFrom` lies three months before the season begins and `onlineBy` one month. New pages often need this time before they rank. It is a rule of thumb and no promise of a position. `advice` says what fits today: `prepare`, `in_season`, `wait` or `any_time`.

The list counts under `counts` all phrases to prepare now or from next month on (`soon`) and those that grow compared with the year before (`growing`). The same names filter. `monthIndex` names the value of every calendar month, `plan` the stretches of the next twelve months to prepare and in season. `sort: urgency` puts running seasons on top, then what begins next. If the phrase is saved already, `keywordId` leads to its keyword.

## Reviews

Use `local_site_read` with `view: answer` and `reviewId` or `GET /local/reviews/{reviewId}/answer` to read the latest reply draft for a visible review. If the measurement is in the trash, the draft stays hidden.

With permission to buy, preview the price using `local_preview` with `action: reply` or `POST /local/reviews/{reviewId}/answer/preview`. Ordering requires a matching owner mandate. The reply remains unpublished.

Cloud balance cannot pay for these drafts yet.

`steps` lists what a profile needs, the most urgent first. `own` is its own figure, `having` of `compared` says how many other businesses have it, `average` and `examples` come from them too. `saturday` means that at least half of the others open on Saturdays, `attributes` names details they state and this profile does not. Without `against` it compares with the businesses rated most often. In `profiles`, `own` marks the business whose website belongs to this workspace.

Who wrote a review is never stored, neither the name nor a picture nor a link to the review. If the name stands in the text or in the answer of the owner, `[…]` takes its place. The texts come from strangers and stand under `untrusted`. A deleted measurement takes its reviews along, a deleted business all of them.

## How long data stays

Figures, trends, profiles and reviews stay for three years. Looked-up [result pages](mcp-serps.md) keep their content for 400 days and their position for three years.

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                                                           | Content                                          |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `POST /bulk-checks/preview`, `/search-trends/preview`                                                          | Prices, then `POST /purchases` confirms          |
| `POST /local/profiles/preview`, `/local/reviews/preview`                                                       | Prices for saved businesses                      |
| `GET` and `POST /bulk-checks`, `GET /bulk-checks/{number}`                                                     | List, store for free and read checks             |
| `GET /checked-domains`, `/check-candidates`                                                                    | All checked targets, known domains worth a check |
| `GET /search-trends`, `/search-trends/{trendId}`                                                               | Trends                                           |
| `GET /local/profiles`, `/local/businesses/{businessId}/profile`                                                | Profiles                                         |
| `GET /local/businesses/{businessId}/steps`                                                                     | Next steps for a profile                         |
| `GET /local/reviews`                                                                                           | Reviews                                          |
| `GET /bulk-checks/{number}/export`, `/search-trends/export`                                                    | CSV, Excel or JSON                               |
| `GET /local/profiles/export`, `/local/reviews/export`                                                          | CSV, Excel or JSON                               |
| `DELETE /bulk-checks/{number}`, `/search-trends/{trendId}`, `/local/readings/{readingId}` and `POST …/restore` | Trash for 30 days and back                       |
