---
name: crawlfoundry-link-gap
description: Finds websites that link to competitors but not to the own website, wins back lost links and turns the promising ones into tasks in Crawl Foundry. Checks the own profile first, sorts out weak and unrelated domains and never writes to anybody. Use for "find link opportunities", "link gap", "who links to our competitors", "win back lost links", "Linklücke", "Wer verlinkt unsere Wettbewerber und uns nicht" or "Finde Linkchancen".
---

# Find links worth having

Ten websites with a real reason to link are worth more than a hundred addresses.

## Before you start

1. `project_context` shows offer, region and partners. Real relations beat every list.
2. `competitors_get` with view `list` needs at least two confirmed competitors that offer the same.
3. Which links help, which are a risk and how to ask for one is in `seo_knowledge`, view `skill`,
   `seo-link-building`.

## Steps

1. **Own profile.** `backlinks_get` with view `summary` shows linking domains, authority and what
   helps next.
2. **Win back first.** `backlinks_list` with view `pages` and filter `broken` shows links that lead to
   missing pages. A redirect on the own website brings them back without asking anybody. View
   `changes` with state `lost` shows links that went away.
3. **The gap.** `competitors_get` with view `link_gaps`, with `minRivals` 2 first. Domains that link to
   several competitors are the most likely to link to a further one.
4. **Sort out.** Open the page behind each candidate. Keep those with a subject that fits, real
   readers and a place where the client belongs, such as an association, a trade list, a supplier or
   an article. Mark the rest with `competitors_save`, action `gap_links` and flag `ignored`.
5. **Reason to link.** For each kept domain note which own page fits and why the other side would
   gain. If no such page exists, that is the first task.
6. **Tasks.** `competitors_save` with action `gap_link_tasks` opens one task per domain, and
   `backlinks_save` with action `lost_tasks` one per lost link. A domain never gets a second task.
7. **Check later.** `backlinks_verify` looks for free whether won links are still there.

## Costs

Saved data and checking links are free. `backlinks_preview` with action `data` for the own profile and
`competitors_preview` for the gap show the price of missing or old lists, `purchases_confirm` buys
exactly that. Long lists cost more, so begin with a few hundred rows. The budget of the connection
is the consent, so name the amount and go on. With `waiting_approval` hand over the link.

## Ask a person

- Before anybody is written to. You prepare the text, a person sends it.
- Someone wants money or a link in return.
- A list of domains should be disavowed at Google. This can do harm and is seldom needed.

## Hand over

A short table with domain, why it fits, the own page to link to, the reason for the other side and
the task. Before it the links that come back with a redirect, because they are the quickest gain.
