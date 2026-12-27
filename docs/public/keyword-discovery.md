# Keyword research

Keyword research turns 1 to 20 seed terms into a list of possible keywords for one country and one language. It supports German, English, French and Spanish. Starting costs nothing. Metrics and further sources are bought only after you confirm a maximum.

When one order returns several spellings of the same term, the spelling with the highest search volume supplies the figures. This also applies when the results arrive in several parts. We never add the volumes together.

## Free sources

Every run first collects what is already there.

- Saved keywords of the website and their metrics from the last 30 days.
- Search terms from Search Console with clicks, impressions, position and page.
- Page titles of the latest site audit, as far as they read like a search term.
- [Suggestions](providers.md#keyword-suggestions) for questions, prepositions, modifiers and, if you like, every letter of the alphabet. A suggestion remains only if it fits the seed. If the service for bought data is not running when you start, the run ends without suggestions.
- Questions users also ask and related searches from stored search results.

Without a seed the page suggests search terms with the most clicks and those on positions 8 to 20. Duplicates, addresses, bare numbers and very long phrases are removed. Every result shows where it comes from.

## Quick wins from your own clicks

If Search Console is connected, the table shows **Your clicks**: how often people clicked through to your website for this phrase and how often it was seen. **Quick wins** keeps the phrases where you already stand at positions 4 to 20. A phrase your website was never seen for shows a dash. Without Search Console the column stays away.

## Paid sources

The trend line stays visible for short series. The percentage compares the latest month with the same month last year. If the series only covers twelve months, the month after it counts. Hover over the percentage to see both months. If both are missing or the baseline is zero, the percentage stays blank. Missing values sort last and drop out of trend filters.

| Source           | What you get                                                           |
| ---------------- | ---------------------------------------------------------------------- |
| Metrics          | Volume, difficulty and cost per click for up to 700 keywords per order |
| Related keywords | Similar terms and longer variants of the seeds or of selected keywords |
| Competitor       | Keywords of another domain, or only those your website lacks           |
| AI questions     | Search queries AI models use to answer a question about your topic     |

AI questions are currently not available in a Docker installation. The card for AI searches then says so and cannot be selected.

The quote shows every line and a maximum and is valid for 10 minutes. You pay the actual amount, rounded up to a full cent, never more than the maximum. The preview separates missing metrics from those older than 30 days. To refresh older metrics, select the keywords or open one keyword. You can reuse metrics for free for 30 days after retrieval, even if the supplier measured them earlier. The values still show the measurement date. Schedules count the interval you chose from retrieval.

If your team is already loading metrics, the price covers only the remaining keywords. When all missing metrics are on the way, the preview tells you. If two people confirm the same offer for related or competitor keywords at the same time or one after the other, only one order starts.

A saved competitor analysis supplies organic keywords at no charge and keeps its original date. To find gaps for free, you also need a complete list for your own website. Otherwise you see a price before you decide.

One purchase of related keywords uses up to 100 search terms, from the seeds, a selection or all filtered results. The dialog names the terms it uses and those it leaves out, with the reason. The same selection then continues with the next ones, and what a run already loaded in the last 30 days is not bought again. A run holds 5,000 keywords, including hidden ones. Close to that limit a purchase asks for fewer keywords per term.

A running purchase shows how many requests are answered and how many new keywords arrived. With 100 terms this takes a few minutes, and you can close the page meanwhile. At the end you see the result or the reason why there is none, and what was charged. "Nothing charged" appears only when that is settled.

AI questions ask each model one question per keyword, or three with the larger scope, and at most 60 per purchase. The dialog shows the usual cost beside the maximum, because a model seldom uses the full amount of searches and text the maximum has to cover.

The result separates observed search queries, which the model really sent, from stated ones it only suggested. A model may also answer without searching. That costs money as well and is not repeated automatically.

If an answer is lost, the amount in question counts against your budget for up to 24 hours. [Check the invoice](invoice-check.md) first. For metrics, related keywords and competitor keywords, you can then request a new quote for just the missing results. Nothing is ordered again automatically.

If all click prices use one currency, the filter shows it. Select a currency to limit matches to that currency. Without a selection, price limits apply across currencies, including in existing rules, saved views, REST and MCP. Import suggests the currency from the price column. Correct any rows with a different currency before importing. No prices are converted.

National and local trends show how many keywords you are comparing. The comparison uses keywords with figures in the latest month, or the preceding month if it covers more keywords. Only months with figures for all those keywords appear. Older series still count towards total volume. If the number of matches changes before you confirm a bulk deletion, check the selection again.

## Search trends

The **Search trends** tab shows when people search for a phrase. Enter phrases or pick saved keywords, check the price under **Load** and confirm. Stored values are free.

- **Table** lists the season, the change on the year and when to start. Sort in the column heads, **Prepare soon** keeps what is due now or next month.
- **Schedule** shows the same phrases on the months ahead: when to prepare, when to be online and when the season runs.
- Select a phrase to open its keyword in the keyword database. A phrase you have not saved shows its figures and can be saved for free.

The average uses measured months in the last twelve calendar months of the series. A shorter average shows how many months it covers. A season needs two consecutive years of monthly figures with searches in both years.

## Search volume of a town or region

Choose a place above the table of the keyword database or of a search. A column then shows the search volume there beside the national figure. Trend and cost per click also change to the place, difficulty and intent always apply to the whole country. Click prices of a place are in US dollars.

Bought keyword figures always cover the whole country. For a keyword with a place they are marked as national in the table and the detail, and the export names what they cover. Figures you entered for the place stay unmarked.

One request covers up to 1,000 keywords at one price, whether you load one or all of them. Collect keywords first and load them together. Stored values are free for 30 days. The quote names the maximum, keywords that cannot be requested and those already on their way. With more than 1,000 open keywords the most searched come first, and the quote says how many stay open.

The request is charged even if Google has no values or only some for the place. Afterwards you see how many keywords have no local value, were answered with a similar spelling only or were not delivered.

- **Not loaded** means nobody asked for this place yet.
- **Cannot be requested** means Google does not accept the keyword, for example because of a special character, more than 80 characters or more than 10 words.
- **No local value** means Google names no volume for this place. That is not zero, and the national figure never takes its place.
- **Similar spelling only** means Google answers the keyword only together with another spelling.
- **shared** marks keywords for which Google gives one common value. The total counts it once.

Local volume is available for German and English and needs your own access for bought data. It is not offered through Connect or in the cloud yet.

## Topics and priority

The position and its history use Google desktop readings for the country. The latest reading counts even if your website disappeared. The percentage beside the demand curve shows its start and end months on hover. You can still see the curve and difficulty when search volume is unavailable.

In **Result pages**, the list and detail use the latest measurement for the same place and device. An unreadable result can leave your position unknown. The page also tells you when Google changed the search. An asterisk marks nationwide archive months without a device, including in local histories. Selecting both devices buys just one history per phrase and language in that country.

Keywords with common word stems form topics. The opportunity runs from 0 to 100 and combines volume (50%), low difficulty (35%) and your own position (15%, with positions 4 to 20 counting most). From 70 it is high, from 40 medium, below that low. The page also names the next step, for example improving a page or creating new content.

## Save and keep

If a result combines imported search volume with bought link figures, the import alone does not let you export that result. This also applies on your own installation.

Saved keywords go to the keyword database together with metrics you have bought. You take over selected keywords or all matches of the current filter, without the ones you take out again. A keyword that is already there keeps its topic, tags, status, target page and note. It only gets the list and the tracking in rankings in addition, if you choose them. That is possible for German and English. For French and Spanish use the CSV export.

In the keyword database you can request metrics for up to 1,000 selected keywords at once. The preview names the maximum for the whole request, and one confirmation covers it. Behind it are orders of up to 100 keywords. If an order cannot start, for example because the balance is used up, the remaining ones are not charged and you can check them again.

A website keeps its 100 latest research runs. Older ones are deleted when you start a new one, unless an order is still open. Under “Earlier research” you can name a run or pin it. Up to 50 pinned runs stay, even when they are older.

If you delete a research run, a keyword, a list or a view, it stays in the [trash](closing.md) for 30 days and is then deleted for good. If you add a deleted keyword again within that time, its metrics, positions, lists and tags come back. Amounts and receipts remain for the invoice check, without search terms or answers. Only people who may edit the website see orders and receipts.

## AI questions in your own installation

A Docker installation does not offer AI questions at the moment, even with a connected OpenRouter account. The service that buys data for keyword research deliberately does not open the key for AI models. AI visibility and agents keep using your OpenRouter account.
