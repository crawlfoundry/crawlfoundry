# See which pages are worth work

Choose the website and open **Content**. It reads the newest audit, Search Console and your saved keywords. Opening the overview needs no model, paid request or visit to your website.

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

**Opportunities** includes broken links even when Google has no data for the target. **All pages** lists pages the audit could read and pages Google knows. You can filter by the reasons above the list. Each page appears under its strongest reason only.

| Reason               | When it applies                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| Page is gone         | The audit found a 404 or 410 and recommends checking links or setting up a redirect             |
| Losing clicks        | At least 20% and five clicks fewer than in the three months before, or a clearly lower position |
| Close to page 1      | Average position above 10 and up to 20                                                          |
| Outdated             | The text has been the same for at least a year                                                  |
| Overlap              | Google shows several of your pages for the same search                                          |
| Too thin             | Little text                                                                                     |
| Topic without a page | A saved keyword none of your pages is about                                                     |

Sort by any column, or switch to **Map** to see score and possible clicks at once. Click a row to open its details beside the list. On a phone, the details replace the list. Choose **Back to the list** to return to your place. A dash means that a figure is unknown. Hover over it to read why.

Select pages to add them to your plan. Each page with open steps gets a free task in the Action Center. Existing tasks count separately. Pages that failed and any pages you selected while waiting stay selected. **Leave as is** takes a page off the list until you bring it back. You find it under **All pages**.

**Download table** uses the filters from the list or map. If the page count fails to load, choose **Try again**.

Before the first audit you see the pages Google knows. The audit adds scores and next steps.

Under **Page is gone**, choose **Add to plan** to remove links or check a redirect, even without a score. The task leaves the website unchanged. **Topic without a page** lists keywords for new content.

## Improve a page

If a page needs maintenance and has no other next step, you can add the maintenance task to your plan directly from the page.

If the latest audit found a 404 or 410, review the suggested redirect or remove outdated links. Creating a task records the recommendation. It changes no links or redirects.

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

**Check text** opens **Compare text with knowledge**. One field takes both. Paste your text or the address of a page on your website, and the line below says what was recognized. Your own pages stand below the field to pick from, the ones changed last first. Every page in the list and its own menu offer **Compare with knowledge**. Reading a page takes up to 45 seconds. If it times out, check that the page opens and try again.

When you reopen a link to a page comparison, the page address loads first. If loading fails, choose **Try again**.

Your text then stands on the left with marked places, and what your knowledge says on the right. Every difference shows both, with source and date. A click on the right jumps to the place on the left and the other way round.

- **Replace** exists only for words on your list and the spelling of your name. For three matches, choose **Replace all 3**. Use **Undo** to reverse a step.
- You decide about figures yourself, with **Change text** or **Change knowledge**.
- **Fine as it is** takes a difference off the list.
- You can only look at a page of your website here. Change it where you maintain it.

The word list matches only the exact word form. For example, “cheap” does not match “cheaper”. If the exact spot is unclear, use the paragraph and quote. The comparison covers at most 50 figures and names and 50 words.

**Structure** checks the text without your knowledge. At 120 words or more the score is the percentage of applicable checks passed. Unmeasured criteria do not reduce it. A number without a Markdown link in the same paragraph is a prompt to check the source. It does not affect the score. You can add a search term and a page title there.

The check treats 1,200.50 euros and 1.200,50 euros as the same price. If a page takes too long to respond, you can retry. If it has no readable text, paste the text yourself.

The comparison is free and saves neither the draft nor the page. **Compare** sends your text to the server, which takes read access to Content. To read a page you need write access to Content and a public address without a query string. A redirect to a different website is blocked. You see what your knowledge says with read access to Knowledge.

Use **Copy text** to take the checked draft with you. If your browser blocks copying, choose **Edit** and copy the text by hand.

## Add knowledge

Under **Knowledge → Add**, bring in a page, a file or text, or analyze your website. See [sources, costs and limits](knowledge.md#add-a-source).

## Set your words

In the company profile, [choose words to avoid and their replacements](knowledge.md#set-your-words).

## Compare a question

Open **Content → Content comparison** and write down what your customers search for. A page, a watched AI question, keyword research and the in-depth analysis lead there too, with the question already in the field. Nothing is bought before you click the button that names the price.

1. **What people want to know** shows the questions that fit your search and that other pages or AI answers ask or answer. Headings of your own page alone do not count, and neither do sources that could not be read. A few questions are not a mistake.
2. **Who answers it** shows the AI answers word for word and the websites behind them. Google takes part with the AI overview of its results page. If Google shows none, the page says so. **Not in the first 10** only appears when every one of these places is known. Otherwise it says **Not found on Google** or **Place unknown**.
3. **What is missing on your page** puts your page beside another one. Click a quote to open its source. **Not found** means the whole page was read and held no answer. **Not readable** leaves that open.
4. **What you write** gives you one paragraph per open question. You enter what only you know right in the text. Then create a task or open everything as a draft. Nothing changes on your website.

If none of your pages matches, you see the closest ones and why they do not fit. You can choose another page. Google and the AI assistants are not asked again for this. You can stop a running comparison and leave the page at any time. If a receipt is still missing, Crawl Foundry waits for it and buys nothing twice.

If the Google results, an AI answer or the text comparison does not arrive, you see the reason and the next step. You can ask for each part again on its own. The maximum price is on the button. If Google is missing and only one assistant answered, the page shows what is missing first and the evidence below it. It does not claim a finished comparison.

## What a content comparison costs

One confirmation covers the results page, selected answers and text analysis. The preview shows which measurements are still usable for free, each price and fee, when the offer expires and the maximum per payer. A direct supplier invoice stays separate from your balance. You can see the available balance if you have billing access.

Matching measurements less than 24 hours old can be reused. Google’s AI overview comes from the same results page. An empty answer does not tell you whether Google displayed an overview. The results page can still cost money.

Text analysis uses your saved choice or the most recently linked account. If your subscription is unavailable, the preview offers a word comparison. It does not switch to your balance. If you stop the run, delivered parts still count. Pending receipts are checked against the original order.

For long pages, the analysis shares the available space across all sources. A valid reply counts against your balance even when it contains no matches. Unreadable or invalid replies are free. You can change your own page once the order has settled.

You can filter tasks by **Content comparison**. Each task shows the question and, when available, the target page. Look for **Content comparison** in activity, order details and billing.

## Where the figures come from

Clicks, impressions and positions cover the last three months in Search Console and the three months before. Page queries use the selected period. Google dates use Pacific time and withhold some queries, so the sum of the queries can be lower than the total of a page. Saved positions use their own dates in UTC. The two sources may end on different days.
