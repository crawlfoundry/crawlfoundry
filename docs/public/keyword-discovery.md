# Keyword research

Use up to 20 starting terms. Each can have up to 80 characters and 10 words. Recognized questions can have up to 180 characters and 30 words. Leave out web addresses, numbers on their own and anything that looks like a secret. A saved keyword such as `???` no longer blocks research.

Keyword research turns 1 to 20 seed terms into a list of possible keywords for one country and one language. It supports German, English, French and Spanish. If you enter more than 20 distinct terms, the field keeps your full input. Split it across searches before starting. This also applies when looking for questions. Starting costs nothing. Metrics and further sources are bought only after you confirm a maximum.

When one order returns several spellings of the same term, the spelling with the highest search volume supplies the figures. This also applies when the results arrive in several parts. We never add the volumes together.

## Finding questions

Research and the keyword library recognize a final question mark or a whole question word at the start. Without a question mark, “Who”, “Can” and “Does” need at least three words. “Who tour” and “wholesale” stay ordinary keywords.

In the keyword database, **AI requests** estimates how often people ask an AI about a keyword. The default view shows it next to Google search volume. You can filter by the estimate even if you hide it under **Columns**. A dash (–) means no estimate is available.

The **Questions** filter includes previously saved keywords. You can use it in smart lists and see the result in exports. Research recognizes German, English, French and Spanish. Use CSV export for French and Spanish questions.

Research uses the website’s exclusion list by default. You edit it under **Settings → Website → Keywords and tracking**. Pass `exclude` with up to 100 texts to replace it for this request, or `[]` to see all results. Terms require a letter or digit and match at word boundaries, preserving punctuation in `.net` and `c++`. Exact matches, purchases and saved keywords remain visible. `counts.excluded` counts excluded suggestions. A metrics purchase without a selection covers visible keywords only.

## Free sources

Every run first collects what is already there.

- Saved keywords of the website and their metrics from the last 30 days.
- Search terms from Search Console with clicks, impressions, position and page.
- Page titles of the latest site audit, as far as they read like a search term.
- [Suggestions](providers.md#keyword-suggestions) for questions, prepositions, modifiers and, if you like, every letter of the alphabet. A suggestion remains only if it fits the seed. If the service for bought data is not running when you start, the run ends without suggestions.
- Questions users also ask and related searches from stored search results.

Include at least one letter or number in each search term filter, including for bulk edits.

Without a seed the page suggests search terms with the most clicks and those on positions 8 to 20. Duplicates, addresses, bare numbers and very long phrases are removed. Every result shows where it comes from.

## Quick wins from your own clicks

If Search Console is connected, the table shows **Your clicks**: how often people clicked through to your website for this phrase and how often it was seen. **Quick wins** keeps the phrases where you already stand at positions 4 to 20. A phrase your website was never seen for shows a dash. Without Search Console the column stays away.

**Not tracked yet** at the top of the **From Search Console** card lists up to 25 Search Console queries in positions 4 to 20 with the most impressions. Saved keywords qualify if you are not tracking them in the selected country and language.

Under **AI searches**, **Searched by multiple AI models** puts searches run by the most distinct models first. The original question appears beside the keyword. Searches that models merely named do not count. Select and save several keywords together. Both filters use existing data for free.

## Paid sources

The trend line stays visible for short series. The percentage compares the latest month with the same month last year. If the series only covers twelve months, the month after it counts. Hover over the percentage to see both months. If both are missing or the baseline is zero, the percentage stays blank. Missing values sort last and drop out of trend filters.

| Source           | What you get                                                           |
| ---------------- | ---------------------------------------------------------------------- |
| Metrics          | Volume, difficulty and cost per click for up to 700 keywords per order |
| Related keywords | Similar terms and longer variants of the seeds or of selected keywords |
| Competitor       | Keywords of another domain, or only those your website lacks           |
| Google questions | Up to 100 questions per term, ordered by monthly searches              |
| AI searches      | Search queries AI models use to answer a question about your topic     |

When you start or extend research, it can reuse searches from saved AI answers for matching seeds, market and language at no cost. The source shows the question, provider and model. Google’s similar questions count as related searches. A connected tool can only read searches it has permission to see.

With two accounts of your own, choose either one or **Both** for **Related** and **Google questions**. Leaving the choice alone keeps your usual supplier. With **Both**, you see two prices and a combined maximum in euros. Buying confirms the orders in sequence. If the second fails, the first stands. Check **Purchases** for each result.

Both orders share the limits of 100 starting terms and 5,000 places. The same request to the same supplier is reused for 30 days, even when ideas and questions use the same request. Each keyword appears once. Hover over the source or focus it with the keyboard to see both origins. The figures come from one source at a time.

The quote shows every line and a maximum and is valid for 10 minutes. You pay the actual amount, rounded up to a full cent, never more than the maximum. The preview separates missing metrics from those older than 30 days. To refresh older metrics, select the keywords or open one keyword. You can reuse metrics for free for 30 days after retrieval, even if the supplier measured them earlier. The values still show the measurement date. Schedules count the interval you chose from retrieval.

If your team is already loading metrics, the price covers only the remaining keywords. When all missing metrics are on the way, the preview tells you. If two people confirm the same offer for related or competitor keywords at the same time or one after the other, only one order starts.

A saved competitor analysis supplies organic keywords at no charge and keeps its original date. To find gaps for free, you also need a complete list for your own website. Otherwise you see a price before you decide.

One purchase of related keywords uses up to 100 search terms, from the seeds, a selection or all filtered results. The dialog names the terms it uses and those it leaves out, with the reason. The same selection then continues with the next ones, and what a run already loaded in the last 30 days is not bought again. A run holds 5,000 keywords, including hidden ones. Close to that limit a purchase asks for fewer keywords per term.

A running purchase shows how many requests are answered and how many new keywords arrived. With 100 terms this takes a few minutes, and you can close the page meanwhile. At the end you see the result or the reason why there is none, and what was charged. "Nothing charged" appears only when that is settled.

Connect charges once for a saved answer, even if it contains no searches. Unreadable answers are free on Connect. With your own account, your provider’s invoice applies.

One permitted source is enough to export a keyword. After download you can see how many keywords were left out for lack of permission. A hidden keyword reappears when another permitted source finds it.

For AI searches, you ask each model one question per keyword, or three with the larger scope, and at most 60 per purchase. With your own account the dialog shows the usual cost beside the maximum, because a model seldom uses the full amount of searches and text the maximum has to cover.

The result separates observed search queries, which the model really sent, from stated ones it only suggested. A model may also answer without searching. That costs money as well and is not repeated automatically.

If an answer is lost, the amount in question counts against your budget for up to 24 hours. [Check the invoice](invoice-check.md) first. For metrics, related keywords and competitor keywords, you can then request a new quote for just the missing results. Nothing is ordered again automatically.

If all click prices use one currency, the filter shows it. Select a currency to limit matches to that currency. Without a selection, price limits apply across currencies, including in existing rules, saved views, REST and MCP. Import suggests the currency from the price column. Correct any rows with a different currency before importing. No prices are converted.

National and local trends show how many keywords you are comparing. The comparison uses keywords with figures in the latest month, or the preceding month if it covers more keywords. Only months with figures for all those keywords appear. Older series still count towards total volume. If the number of matches changes before you confirm a bulk deletion, check the selection again.

## Find questions

Research keeps questions up to 180 characters and 30 words. **Left out** shows counts by reason. Buying metrics is limited to 80 characters and 10 words. The preview lists longer questions. They stay in the research and remain selectable.

**Google questions** uses the account for related keywords. Check the maximum and the price for no results before buying. A valid empty reply costs only the displayed base fee. A per-row account charges nothing for it. Repeat the same request in this research for free for 30 days, including empty replies. When few people search, you can start again for free with a broader term. Connect and Cloud do not charge for unreadable replies. With your own account, your supplier invoices you directly.

[AI visibility → Questions → Find](visibility.md#find-questions) shows the same run as grouped questions, and so does the API. The question with the most searches leads. Every variant keeps its own figures and sources. **No figures yet**, **Few searches** and **Probably unrelated** follow. The regular view and your selection stay unchanged.

## Search trends

The **Search trends** tab shows when people search for a phrase. Enter phrases or pick saved keywords, check the price under **Load** and confirm. Stored values are free.

- **Table** lists the season, the change on the year and when to start. Sort in the column heads, **Prepare soon** keeps what is due now or next month.
- **Schedule** shows the same phrases on the months ahead: when to prepare, when to be online and when the season runs.
- Select a phrase to open its keyword in the keyword database. A phrase you have not saved shows its figures and can be saved for free.

The average uses measured months in the last twelve calendar months of the series. A shorter average shows how many months it covers. A season needs two consecutive years of monthly figures with searches in both years.

## Search volume of a town or region

Choose a place above the table of the keyword database or of a search. A column then shows the search volume there beside the national figure. Trend and cost per click also change to the place, difficulty and intent always apply to the whole country. Local trends include months up to the month of the request. Click prices of a place are in US dollars.

Bought keyword figures always cover the whole country. For a keyword with a place they are marked as national in the table and the detail, and the export names what they cover. Figures you entered for the place stay unmarked.

One request covers up to 1,000 keywords at one price, whether you load one or all of them. Collect keywords first and load them together. Stored values are free for 30 days. The quote names the maximum, keywords that cannot be requested and those already on their way. With more than 1,000 open keywords the most searched come first, and the quote says how many stay open.

The request is charged even if Google has no values or only some for the place. Afterwards you see how many keywords have no local value, were answered with a similar spelling only or were not delivered.

- **Not loaded** means nobody asked for this place yet.
- **Cannot be requested** means Google does not accept the keyword, for example because of a special character, more than 80 characters or more than 10 words.
- **No local value** means Google names no volume for this place. That is not zero, and the national figure never takes its place.
- **Similar spelling only** means Google answers the keyword only together with another spelling.
- **shared** marks keywords for which Google gives one common value. The total counts it once.

Local search volume is available in German and English in Cloud, with your own supplier account or through [Connect](connect.md) if enabled for your connection. Check the payer and maximum price before buying. The open table refreshes when the figures arrive.

In the keyword database, use **Search result type** to find results with or without images, for example. Only the latest measurement counts. If it did not check for images or there is no measurement, neither choice matches. You can save the filter as a view.

## Topics and priority

The position and its history use Google desktop readings for the country. The latest reading counts even if your website disappeared. The percentage beside the demand curve shows its start and end months on hover. You can still see the curve and difficulty when search volume is unavailable.

In **Result pages**, the list and detail use the latest measurement for the same place and device. An unreadable result can leave your position unknown. The page also tells you when Google changed the search. A question mark next to a month means at least one of the top ten results was unreadable. An asterisk marks nationwide archive months without a device, including in local histories. Selecting both devices buys just one history per phrase and language in that country.

Keywords with common word stems form topics. The opportunity runs from 0 to 100 and combines volume (50%), low difficulty (35%) and your own position (15%, with positions 4 to 20 counting most). From 70 it is high, from 40 medium, below that low. The page also names the next step, for example improving a page or creating new content.

Your ideas open with the topics, and the switch above the list changes to the keywords. Sort by any column. Select a topic to see its opportunity, the next step, your page and its keywords beside the list. The page is the one of the keyword you rank best for. **All keywords** opens them as a filtered list. Keywords without a topic are listed below the table. You can select up to 20 topics at once and save them, fetch their metrics or plan content.

Open a keyword and choose **Save to list**. Select an existing manual list by name or choose **New list …** to create one. **No list** saves the keyword in the database without assigning it to a list.

In the keyword database, **Topics × status** shows your website’s status names. Select a count to open the matching keywords. A dash means no search volume was measured. A measured zero stays 0.

## Add your own keywords

In **Keyword database**, choose **Add keywords**. Type one keyword per line, paste a table or drop a CSV, TSV or Excel file (`.xlsx`) up to 4 MB. You can add up to 10,000 rows. **Template** downloads an empty table with all columns.

- At the top you see how many keywords are new, already saved, repeated or unclear. Click a number to see the rows and the reason.
- From ten lines on, the field becomes a list with pages.
- Select the number of recognized columns to check the header, column assignments and date of the metrics.
- Measurement dates must fall between 1 January 2000 and today. When moving keywords, the import uses the exported measurement date (`metrics_at`). The file date or your chosen date applies only if that date is missing.
- Quote values that contain the separator. Write monthly figures as `2024-01=30 2024-02=25`. The import skips invalid rows.
- Market, device and place come from the settings of the website. You can change them here and choose a list.

Saving is free. Existing keywords can gain list membership, tracking or your own metrics. **Track positions** can cost money at the next measurement. Keep the window open while saving. If you pause, saved rows stay saved. Choose **Continue saving** to finish the rest.

## Save and keep

Switching research runs closes the open dialog. If you already submitted a save, it can finish in the background without closing a new dialog.

If a result combines imported search volume with bought link figures, the import alone does not let you export that result. This also applies on your own installation.

Saved keywords go to the keyword database together with metrics you have bought. You take over selected keywords or all matches of the current filter, without the ones you take out again. A keyword that is already there keeps its topic, tags, status, target page and note. It only gets the list and the tracking in rankings in addition, if you choose them. That is possible for German and English. For French and Spanish use the CSV export.

In the keyword database you can request metrics for up to 1,000 selected keywords at once. The preview names the maximum for the whole request, and one confirmation covers it. Behind it are orders of up to 100 keywords. If an order cannot start, for example because the balance is used up, the remaining ones are not charged and you can check them again.

A website keeps its 100 latest research runs. Older ones are deleted when you start a new one, unless an order is still open. Under “Earlier research” you can name a run or pin it. Without a name it is called by its first keyword, followed by how many more there are. Point at it to see all keywords. Country and language show when they differ from those of your website. Up to 50 pinned runs stay, even when they are older.

If you delete a research run, a keyword, a list or a view, it stays in the [trash](closing.md) for 30 days and is then deleted for good. If you add a deleted keyword again within that time, its metrics, positions, lists and tags come back. Amounts and receipts remain for the invoice check, without search terms or answers. Only people who may edit the website see orders and receipts.

## Access to AI searches

On your own installation, choose your OpenRouter account or Connect for AI answers. Cloud balance is not enabled for these texts yet. Check the payer and maximum price. The app distinguishes searches the model ran from suggestions. Connect supplies suggestions.

If the card is locked, check AI access with your operator. Older Connect services need an update. If a purchase is interrupted, check the order before buying again. An unanswered request is never sent twice.

## Questions from AI answers

Request up to 250 questions at once. Choose an available country and language. Select Google or ChatGPT, or leave the platform open to request both for one base fee. The preview includes the price for an empty answer. You pay the base fee plus delivered rows. A valid empty list costs the base fee. The same request is free for this website for 30 days, even in another research run. If some rows are unreadable, you keep the usable ones and pay for the delivered rows. Cloud and Connect do not charge for a wholly unreadable reply. With your own account, your supplier's invoice applies. Each stored answer keeps up to 1,500 characters and eight source domains, including your website if cited.

You need purchase rights for research and AI visibility. If the country list cannot be loaded, other sources remain available. Questions longer than 180 characters stay in the check. Matching questions share a row with their sources. Google searches and ChatGPT estimates stay separate. Each source's permissions apply to exports.
