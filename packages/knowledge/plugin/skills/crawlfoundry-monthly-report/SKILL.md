---
name: crawlfoundry-monthly-report
description: Prepares the monthly SEO report for a client in Crawl Foundry. Checks which data is there, reads every figure first, writes the explanation in the words of the client and saves the report as a draft for a person to finish and send. Use for "write the monthly report", "prepare the client report for November", "summarize last month for the client", "Erstelle den Monatsbericht", "Bereite den Kundenbericht vor" or "Was ist letzten Monat passiert".
---

# Prepare the monthly report

The figures come from the app. Your part is to say what they mean and what follows.

## Before you start

1. `project_context` holds goals, tone and what was promised. Measure the month against the goals.
2. `reports_get` with view `list` shows earlier reports. Read the last one with view `content`, so that the new one
   answers its open points and keeps its chapters.
3. `reports_get` with view `options` shows which chapters have data in the period, what fills
   the empty ones and which templates exist. Without a period it is the last full month.
4. What belongs in a report and how to read figures is in `seo_knowledge`, view `skill`,
   `seo-reporting`.

## Steps

1. **Read.** `reports_get` with view `preview` returns every figure of the report. Never write a
   figure that is not in it.
2. **Explain.** For the two or three largest changes find the reason: `search_opportunities` with view
   `movers`, `actions_get` with view `impact_website` for finished work, `audit_overview` with view
   `compare` for the technical state. Without a reason, say that it is not known.
3. **Choose chapters.** Leave out what has no data or says nothing this month.
4. **Write.** `intro` gives the result in three to five sentences, `texts` holds two or three
   sentences per chapter: what happened, why, what is next. Bad news goes in as well. No terms the
   client would have to look up.
5. **Look at it.** Call the preview again with your words and read it as the client would.
6. **Save.** `reports_save` with action `create` and `draft: true`. Show the user the link.
7. **Finish** with action `update` and `finish` only when the user says so.

## Costs

Creating a report buys nothing. If a chapter lacks data that has to be bought, say what it would
bring and let the user decide. Do not buy only to fill a chapter.

## Ask a person

- The goals of the client are not known.
- A sentence would promise something, blame somebody or mention money.
- Always before the report leaves the house. `reports_share` makes a public link and `reports_send`
  sends mail. Use them only when the user asked for it and agreed to the recipients.

## Hand over

The link to the draft, the three most important statements, and what is still open: chapters
without data, texts to confirm, recipients.
