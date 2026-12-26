---
name: crawlfoundry-page-update
description: Improves one existing page of the website with everything Crawl Foundry knows about it. Reads findings, search queries, rankings and facts about the client in one go, writes the new text with proof, checks it and hands it in for approval or changes it in the project at hand. Use for "improve this page", "refresh this article", "why is this page not ranking and fix it", "rewrite title and description", "Überarbeite diese Seite", "Bring den Artikel auf den neuesten Stand" or "Welche Seite soll ich zuerst überarbeiten".
---

# Improve one page

Keep what already works. A page with clicks can lose them through a rewrite.

## Before you start

1. No page named: `content_inventory` with view `care` lists pages that need work, the most urgent
   first. Propose the first one with its reason.
2. `page_details` answers in one call what is known: findings, search queries, positions, index
   state, visits and links. If Google has not taken the page in, solve that first.
3. `project_context` holds tone, offer and rules. Entries nobody confirmed are hints, not facts.
4. `actions_list` with the page shows whether somebody works on it already.
5. The rules are in `seo_knowledge`, view `skill`: `seo-content-refresh` for the text,
   `seo-titles-snippets` for title and description. Follow them instead of your memory.

## Steps

1. **Aim.** `search_performance` with view `query_pages` shows which searches the page is found for.
   Choose one main search and what the reader wants to do. If another own page is found for the same
   search, decide first which one stays.
2. **Material.** `content_briefs` with `view: preview` for the main search collects intent, questions, stored
   results, confirmed facts and link targets.
   If a result page of the main search is stored, `serp_benchmark` compares the page with the first
   ten results for free. Read it with `serp_get`, view `benchmark`. Missing topics count, length
   alone does not.
3. **Read the page itself**, as it is live today. Stored values can be older.
4. **Write.** Change what the findings and the searches ask for and leave the rest. Every figure,
   price and promise needs a source from the client. What you cannot prove, leave out or ask.
5. **Links.** `link_suggestions` with view `text` names link targets and pages that should link here.
6. **Check.** `content_check` with the new text. Solve what it reports, above all conflicts with
   facts of the client.
7. **Hand in.** With the project at hand change the files as the user is used to. Otherwise make a
   task with `actions_save`, claim it with `actions_work` and hand in the texts before and after
   with its action `submit`. A person approves it in the app.
8. **Afterwards.** When it is live, `audit_start` with action `recheck` checks the page. If it
   answers `needs_purchase`, nothing started and the check has a price here: name it first.
   `actions_get` with view `impact` shows after four weeks what changed in Google.

## Costs

All of this works with saved data and is free. Buy current positions with `keyword_data_preview`
and `purchases_confirm` only if the decision depends on them, and name the amount.

## Ask a person

- Facts, prices, legal statements or experience the text needs and nobody has confirmed.
- The page should merge, move to another address or disappear.
- The aim of the page changes, for example from advice to selling.

## Hand over

What changed and why, in a few lines a client understands: main search, new title and
description, new or removed parts, open questions. Say what you did not touch on purpose.
