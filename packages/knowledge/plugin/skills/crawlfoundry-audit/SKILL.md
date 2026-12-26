---
name: crawlfoundry-audit
description: Works through the technical audit of a website in Crawl Foundry from the most important finding down. Reads the newest crawl or starts one, separates single pages from faults in a template, fixes or hands over tasks with proof and checks the repair again. Use for "check our website", "work through the audit", "fix the technical SEO errors", "why did the health score drop", "Arbeite das Audit ab", "Prüfe unsere Website" or "Behebe die technischen Fehler".
---

# Work through the audit

One fault in a template can explain hundreds of findings. Look for the cause before you fix pages
one by one.

## Before you start

1. `audit_overview` with view `summary` gives the health score, what moved it and what to fix
   first. Send `language`.
2. No audit, or older than the last larger change: `audit_preview` shows the size, `audit_start` with
   action `crawl` begins and `audit_overview` with view `progress` follows it. It takes minutes, so
   ask as often as the answer says and not in a loop.
3. What a finding means for Google and in which order to work is in `seo_knowledge`, view `skill`,
   `seo-site-audit`.

## Steps

1. **Order.** `audit_findings` with view `list`. Errors that keep pages out of Google come first,
   then those on pages with clicks. `audit_overview` with view `compare_pages` and `lostClicks` shows pages
   where a new finding and fewer clicks meet.
2. **One finding.** View `rule` explains it, names the fix and lists the pages with proof. If they
   share a folder or a template, the cause is there.
3. **Is it already in work?** `actions_list` shows open tasks. Findings somebody accepted are in view
   `exceptions`. Leave those alone.
4. **Check it live** before you change anything. The crawl may be older than the page.
5. **Fix or hand over.** With the project at hand fix the cause, not the symptom. Otherwise
   `actions_save` with action `create` turns the finding into a task. One task per cause.
6. **Check again.** When the fix is live, `audit_start` with action `recheck` checks the pages of the
   finding. Only then is it done. For pages Google left out, `search_sync` with `action: index` asks for the state.
7. Go on with the next finding until the agreed amount is done.

## Costs

The own crawler and all reading are free. Checks of the Google index cost no money but are limited
per day, so name the most important addresses only.

## Ask a person

- Redirects, robots rules, noindex, canonical addresses or deleting pages. These can take pages out
  of Google.
- A finding looks intended. Do not accept it on your own, say why it may be fine.
- The fix needs access you do not have.

## Hand over

What is fixed and checked, what waits for release, what became a task and what needs a decision.
Name findings in plain words with the number of pages, not by their code. Give the health score
only next to the one before and what moved it.
