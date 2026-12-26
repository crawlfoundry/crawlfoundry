---
name: crawlfoundry-keyword-research
description: Takes a keyword research from the first idea to a saved, sorted list in Crawl Foundry. Starts from the offer of the client, collects phrases for free, buys missing figures only for a shortlist, decides one page per topic and saves the list with status, topic and target page. Use for "do a keyword research", "find keywords for our new service", "which topics should we write about", "Mach eine Keyword-Recherche", "Finde Keywords für unsere neue Leistung" or "Welche Themen fehlen uns".
---

# From an idea to a saved keyword list

The result is a list in the app that a person can open and work with, not a table in the chat.

## Before you start

1. `project_context` shows what the client sells, to whom, in which market and language, and what
   was decided before. With several websites take the one the user means.
2. `keywords_list` with view `summary` and `research_get` with view `list` show what is there.
   Extend a research about the same subject instead of starting over.
3. How to judge demand, intent and competition is in `seo_knowledge`, view `skill`,
   `seo-keyword-research`. Read it before you choose.

## Steps

1. **Seeds.** Take 3 to 10 phrases in the words customers use. If the user gave none,
   `research_ideas` with view `starts` names searches that already bring clicks, and view
   `competitors` names rivals to look at.
2. **Collect.** `research_start` with the seeds, market and language. Read `research_get` with view
   `summary` after about a minute, until it no longer says `collecting`.
3. **Read.** View `topics` first, one topic usually fits one page. Then view `keywords` with sort
   `-opportunity`, and view `questions` for what the page has to answer.
4. **Shortlist.** Keep what the client can really offer. Leave out other brands, jobs and places
   they do not serve. For each topic note the main phrase and whether a page exists already. The
   topic shows the own place, `content_inventory` with view `overlaps` shows pages that compete.
5. **Save.** `research_save` with `action: save` puts the shortlist into a list with a clear name.
6. **Figures.** `research_metrics` reads what is there for free. For the rest see Costs.
7. **Sort out.** With the figures drop what is not worth a page. `keywords_save` with action `bulk`
   sets topic, priority and status, action `change` sets the target page.
8. **Watch.** `rankings_track` with action `add` only if the user wants rankings watched. Its answer
   says whether a paid schedule will measure these keywords.

## Costs

Collecting, reading and saving are free. Only missing figures and positions cost money.
`keyword_data_preview` shows the price for the list, or for `phrases` nobody has saved yet, and
what is there for free. `purchases_confirm` buys exactly that. `research_preview` prices more keywords for the research (action `research`)
and the result page of a phrase nobody has saved (action `serp_pages`). Buy for the shortlist, never for everything found. The
budget of the connection is the consent, so name the amount and go on. With `waiting_approval`
hand over the link and finish the parts that need no figures.

## Ask a person

- Market, language or offer do not follow from the project.
- Two topics fit the same page and both choices are plausible.
- The user wants more bought than the shortlist needs.

## Hand over

Name the list with its link, then a short table with topic, main phrase, search volume,
difficulty, own place, and new page or existing page. Say which page to make first and why. Leave
unknown figures empty and say so. If a decision will matter later, such as topics the client does
not want, store it with `project_remember`.
