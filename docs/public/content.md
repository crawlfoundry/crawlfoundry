# See which pages are worth work

Choose the website and open **Content**. It reads the newest audit, Search Console and your saved keywords. No model, no paid request and no visit to your website is needed.

## Content score

Every page of the newest audit gets a score from 0 to 100, in the app and through the [content API and MCP tools](mcp-content.md). This needs no extra fetch and no model. Every audit keeps a short remainder of each page for its history. Only the newest one keeps outline, frequent words and the place of the hardest paragraph. The audit never keeps the text.

| Part           | Weight | What counts                                                                                                                                                                                                                                                     |
| -------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Topics         | 30     | Share of the words from your own search queries that appear in the title or among the frequent words of the page. Up to five queries with at least 10 impressions count. Endings and compounds count, words below four letters are left out.                    |
| Intent         | 15     | Share of the impressions whose query fits the marking as an offer or an article. Needs a clear marking of this page and clear buying or information queries for at least half of the impressions. A service marked on most pages of the website does not count. |
| Structure      | 15     | Half for exactly one main heading, half for one subheading per 300 words.                                                                                                                                                                                       |
| Readability    | 10     | Words per sentence plus the percentage of words longer than six letters (LIX). Above 50 in German and 40 in English every unit costs three percentage points. Counted in running text from 100 words.                                                           |
| Freshness      | 10     | Full credit for 180 days after the last change, then down to zero over 365 days.                                                                                                                                                                                |
| Internal links | 10     | Full credit from three other pages that link here from their content. Needs a complete audit. The home page is left out.                                                                                                                                        |
| Sources        | 10     | Share of the paragraphs with statistics or studies that name a source, as a link to another website, a footnote or in words. Prices, years and phone numbers are no such claims.                                                                                |

Every part names what was found and what was expected. A part that could not be measured is empty, gives its reason and costs nothing. The weighted sum is divided by the measured weight. Below 60 measured weight points the result is provisional.

The next steps name the points each one can win. The steps of a part add up to exactly what the part is missing.

These pages have no score, because it would mislead. `unscored` says why.

- They are kept out of search.
- They are legal texts such as the imprint.
- They are contact, cart, checkout, account or search pages.
- They have fewer than 120 words.

A page the audit could not read has no score either. It stays in the list as long as Google shows it, so you notice a dead address.

The first audit cannot know when a text was written. `changedAt` is the audit that first found another text. Until then `unchangedSince` says how long the text has been the same at least, and freshness counts it from 180 days on.

History uses the same search queries for all audits, so a change comes from the page. A difference needs the same rules and the same measured parts. A recheck of single pages, a selected export or an interrupted audit never replaces the audit of the whole website.

Potential clicks are an estimate of additional clicks. They are the impressions of the page times your own click rate on better places of page one, less the clicks the page already has. `basis` gives that rate and its impressions. With fewer than 100 impressions there the estimate stays empty. The home page does not count, because people find it by your name. The estimate is separate from the score and neither promises a ranking.

## Choose a page

**Opportunities** starts with the pages where work pays off. **All pages** also lists the others, including pages only Google knows. The six reasons above the list work as filters. A page appears under its strongest reason only.

| Reason          | When it applies                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------- |
| Losing clicks   | At least 20% and five clicks fewer than in the three months before, or a clearly lower position |
| Close to page 1 | Average position above 10 and up to 20                                                          |
| Outdated        | The text has been the same for at least a year                                                  |
| Overlap         | Google shows several of your pages for the same search                                          |
| Too thin        | Little text                                                                                     |
| Page missing    | A saved keyword none of your pages is about                                                     |

Sort by any column, or switch to **Map** to see score and possible clicks at once. Click a row to open its details beside the list. A dash means that a figure is unknown. Hover over it to read why.

Select pages to add them to your plan. Each page with open steps gets a free task in the Action Center. Existing tasks count separately. Only pages that failed stay selected. **Leave as is** takes a page off the list until you bring it back. You find it under **All pages**.

Before the first audit you see the pages Google knows. The audit adds scores and next steps.

## Improve a page

1. **Score** shows the seven parts. Choose one to see what was found and what was expected. The next steps name the points each one can win. Tick the ones you want.
2. **Compare topics** reads the first ten results for the strongest search of the page and shows which topics they cover and you do not. The maximum price is on the button. Stored results are free.
3. **Hand to agent** turns the chosen steps into a task and shows the maximum price before it starts. One confirmation is enough. You can also copy the order for your own agent, free of charge.
4. **Queries** lists the searches Google shows the page for and whether the text answers them. A dash means the words could not be checked. These queries are left out of both coverage totals. Click one to see how often Google shows your other pages for the same search. **Plan search opportunity** keeps the figures as evidence in a work package. It appears for a current, verifiable loss only.
5. **History** shows the clicks per week, the parts of the score before and today, and what changed on the page since the audit before. The total includes the first partial week even when the chart omits it. If the weekly clicks of the page are not stored yet, they are fetched once from Search Console, free of charge.

**Check against site knowledge** sits under **Sources**. It shows the profile and the reviewed entries that name this page as their source and are valid today.

## Plan a missing page

**Planning** lists saved keywords without a page, and topics you add yourself. Sort all missing keywords by search volume or difficulty. Use **More** after the first 500. Each topic has a brief with four parts.

- **Goal** names searches per month, difficulty, intent and the months with the most searches. It also shows your saved notes.
- **Structure** keeps your own headings. Otherwise it suggests headings from the newest stored results, including those bought here. If you compared the first page before, you can see how many pages cover each point, even when the saved result list is empty.
- **Facts** lists what your knowledge holds on the topic and what is missing. Enter the answer right there. It is saved in **Knowledge**. If you may not confirm entries, somebody on the team does it.
- **Links** names own pages the new page should link to.

The copy and the agent task keep your notes and outline. Reopening an unchanged brief reuses its task. Deleting a topic in Planning moves all versions of its brief to the bin for 30 days. **Undo** brings them back together.

## Check a text

**Check text** runs in the browser and discards the draft when the window closes. At 120 words or more the score is the percentage of applicable checks passed. Unmeasured criteria do not reduce it. A number without a Markdown link in the same paragraph is a prompt to check the source. It does not affect the score.

## Where the figures come from

Clicks, impressions and positions cover the last three months in Search Console and the three months before. The queries of a page follow the period you choose in the header. Google dates use Pacific time and withhold some queries, so the sum of the queries can be lower than the total of a page. Saved positions use their own dates in UTC. The two sources may end on different days.
