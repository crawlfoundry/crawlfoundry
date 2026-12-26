---
name: crawlfoundry-traffic-drop
description: Explains why clicks, impressions, visitors or rankings of a website fell, with dated evidence from Crawl Foundry. Dates the drop, checks measurement, season, technical faults, own changes and competitors in that order and says how sure the reason is before anyone changes a page. Use for "why did our traffic drop", "we lost rankings", "clicks are down", "were we hit by an update", "Warum haben wir weniger Besucher", "Unsere Rankings sind gefallen" or "Erkläre den Rückgang".
---

# Explain a drop

Prove the reason first. Changing pages on a guess makes the next analysis harder.

## Before you start

1. `project_context` shows known changes such as a relaunch, and the goals.
2. The method and the known Google updates are in `seo_knowledge`, view `skill`, `seo-traffic-drop`.
   Work along it. The steps here name the tools for each part.
3. `search_performance` with view `connection` tells whether Search Console is connected and up to
   which day. The last two or three days are not complete.

## Steps

1. **Date it.** `search_performance` with view `summary`, `interval` day and `compare` to the year
   before. A sharp edge points to a fault or a change, a slope to demand or competition.
2. **Is it real?** Compare with `visitors`, view `summary`, for the same days. If only one of the two
   falls, look at the measurement first.
3. **Where.** `search_opportunities` with view `movers` for searches and for pages,
   `search_performance` with view `breakdown` for devices and countries. Clicks down with stable
   positions is another problem than lost positions.
4. **Technical.** `audit_overview` with view `compare` for the audits around the day, `index_status` with view `history` for
   pages Google dropped, `page_details` for the pages that lost most.
5. **Rankings.** `rankings_get` with view `movers` for the same period, then `rankings_keywords` with view `diagnosis` and
   the keyword or the page. It answers with possible reasons, evidence and what speaks against.
6. **Links.** `backlinks_list` with view `changes` for the same days. `to` names the page a lost link
   pointed to. The diagnosis names lost links to its page, or under `gaps` that they are unknown.
7. **Others.** `serp_get` with view `changes` shows who took the places and whether new elements push
   results down.
8. **Weigh up.** For each reason note what speaks for it, what against and what is missing. If two
   remain, say so.

## Costs

This analysis is free with saved data. If no positions were measured near the day, buying today
does not bring them back. A current measurement with `keyword_data_preview` helps only to see
whether the drop is still there. Name the amount before `purchases_confirm`.

## Ask a person

- What was changed around that day, when neither audit nor tasks show it.
- Search Console is not connected. `search_console_save` with action `connect` gives the link, only a
  person can connect it.
- The likely reason needs a step that is hard to undo, such as a redirect or a rollback.

## Hand over

Start with the answer: what fell, from when, by how much, and the most likely reason with how sure
you are. Then the evidence with dates, what you ruled out and what is missing. End with one to
three next steps. With consent open them with `actions_save`, and store the finding with
`project_remember` so that nobody searches again.
