---
name: crawlfoundry-competitor-gap
description: Finds the searches where competitors are found on Google and the own website is not, and turns the ones that fit into keywords and tasks in Crawl Foundry. Confirms the right competitors, reads saved data first and names the price before fresh data is fetched. Use for "what do our competitors rank for", "content gap", "keyword gap", "where are we behind", "Wettbewerbslücke", "Wofür ranken unsere Wettbewerber und wir nicht" or "Vergleiche uns mit der Konkurrenz".
---

# Close the gap to competitors

A gap is only worth work when the client offers what the searcher wants. Fewer, fitting gaps
beat a long list.

## Before you start

1. `project_context` shows offer, market, goals and what was ruled out before.
2. `competitors_get` with view `list` shows confirmed ones, with state `suggested` proposals. Shops, portals and encyclopedias
   often rank without being competitors. If fewer than two are confirmed, propose three to five
   with their evidence and ask. `competitors_save` with action `set` stores the answer.
3. Rules for judging searches are in `seo_knowledge`, view `skill`, `seo-keyword-research`.

## Steps

1. **Who is ahead.** `competitors_get` with view `overview`, then view `topics` for where the
   demand is missed.
2. **Read the gaps.** `competitors_get` with view `gaps`. Set `minRivals` to 2 or more first,
   because one competitor alone can be chance. `unknown` names competitors without saved data.
3. **Fetch what is missing** only if the answer depends on it, see Costs.
4. **Check the fit.** Go by topic, not by single phrase. `serp_get` with view `page` shows a stored
   result page and what kind of page Google prefers there. `content_inventory` with view `pages`
   shows whether the website has a page that only needs work.
5. **Decide per topic:** improve an existing page, make a new one, or leave it.
6. **Take over.** `competitors_save` with action `gap_keywords` saves the chosen ones into a list,
   makes tasks of them or hides what does not fit, so that it does not come back.
7. For a single strong competitor `competitors_get` with view `duel` shows the pages that bring
   them the lead.

## Costs

Saved data is free. `competitors_preview` shows the price for missing or old data and what is
there for free, `purchases_confirm` buys exactly that and `runs_get` says when it is done. Fetch
the competitors that matter, not all. The budget of the connection is the consent, so name the
amount and go on. With `waiting_approval` hand over the link and continue with saved data.

## Ask a person

- Who the real competitors are, when the evidence is thin.
- A topic looks strong but is not in the offer of the client.
- More than about ten tasks would come out of it. Agree on the order first.

## Hand over

Three to seven topics, each with its search volume, who is ahead with which page, what the website
has today and the next step. Name what you saved, hid and made into tasks, with links. Say how old
the data is when it is older than a month.
