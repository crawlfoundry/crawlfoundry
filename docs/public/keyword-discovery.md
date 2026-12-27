# Keyword research

Keyword research turns 1 to 20 seed terms into a list of possible keywords for one country and one language. It supports German, English, French and Spanish. Starting costs nothing. Metrics and further sources are bought only after you confirm a maximum.

## Free sources

Every run first collects what is already there.

- Saved keywords of the website and their metrics from the last 30 days.
- Search terms from Search Console with clicks, impressions, position and page.
- Page titles of the latest site audit, as far as they read like a search term.
- [Suggestions](providers.md#keyword-suggestions) for questions, prepositions, modifiers and, if you like, every letter of the alphabet. A suggestion remains only if it fits the seed. If the service for bought data is not running when you start, the run ends without suggestions.
- Questions users also ask and related searches from stored search results.

Without a seed the page suggests search terms with the most clicks and those on positions 8 to 20. Duplicates, addresses, bare numbers and very long phrases are removed. Every result shows where it comes from.

## Paid sources

| Source           | What you get                                                           |
| ---------------- | ---------------------------------------------------------------------- |
| Metrics          | Volume, difficulty and cost per click for up to 700 keywords per order |
| Related keywords | Similar terms and longer variants of the seeds or of selected keywords |
| Competitor       | Keywords of another domain, or only those your website lacks           |
| AI questions     | Search queries AI models use to answer a question about your topic     |

AI questions are currently not available in a Docker installation. The card for AI searches then says so and cannot be selected.

The quote shows every line and a maximum and is valid for 10 minutes. You pay the actual amount, rounded up to a full cent, never more than the maximum. Metrics from the last 30 days are not bought again, and a competitor analysis from the domain overview is reused for free.

One purchase of related keywords uses up to 100 search terms, from the seeds, a selection or all filtered results. The dialog names the terms it uses and those it leaves out, with the reason. The same selection then continues with the next ones, and what a run already loaded in the last 30 days is not bought again. A run holds 5,000 keywords. Close to that limit a purchase asks for fewer keywords per term.

A running purchase shows how many requests are answered and how many new keywords arrived. With 100 terms this takes a few minutes, and you can close the page meanwhile. At the end you see the result or the reason why there is none, and what was charged. "Nothing charged" appears only when that is settled.

AI questions ask each model one question per keyword, or three with the larger scope, and at most 60 per purchase. The dialog shows the usual cost beside the maximum, because a model seldom uses the full amount of searches and text the maximum has to cover.

The result separates observed search queries, which the model really sent, from stated ones it only suggested. A model may also answer without searching. That costs money as well and is not repeated automatically.

If an answer is lost, the order stays open and stops further purchases of this run. The maximum keeps counting for up to 24 hours. [Check the invoice](invoice-check.md) instead of buying again.

## Search trends

The **Search trends** tab shows when people search for a phrase. Enter phrases or pick saved keywords, check the price under **Load** and confirm. Stored values are free.

- **Table** lists the season, the change on the year and when to start. Sort in the column heads, **Prepare soon** keeps what is due now or next month.
- **Schedule** shows the same phrases on the months ahead: when to prepare, when to be online and when the season runs.
- Select a phrase to open its keyword in the keyword database. A phrase you have not saved shows its figures and can be saved for free.

A season needs at least two years of monthly searches. With fewer the page says so instead of guessing.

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

Keywords with common word stems form topics. The opportunity runs from 0 to 100 and combines volume (50%), low difficulty (35%) and your own position (15%, with positions 4 to 20 counting most). From 70 it is high, from 40 medium, below that low. The page also names the next step, for example improving a page or creating new content.

## Save and keep

Saved keywords go to the keyword database together with metrics you have bought. You take over selected keywords or all matches of the current filter, without the ones you take out again. A keyword that is already there keeps its topic, tags, status, target page and note. It only gets the list and the tracking in rankings in addition, if you choose them. That is possible for German and English. For French and Spanish use the CSV export.

In the keyword database you can request metrics for up to 1,000 selected keywords at once. The preview names the maximum for the whole request, and one confirmation covers it. Behind it are orders of up to 100 keywords. If an order cannot start, for example because the balance is used up, the remaining ones are not charged and you can check them again.

A website keeps its 100 latest research runs. Older ones are deleted when you start a new one, unless an order is still open. Under “Earlier research” you can name a run or pin it. Up to 50 pinned runs stay, even when they are older.

If you delete a research run, a keyword, a list or a view, it stays in the [trash](closing.md) for 30 days and is then deleted for good. If you add a deleted keyword again within that time, its metrics, positions, lists and tags come back. Amounts and receipts remain for the invoice check, without search terms or answers. Only people who may edit the website see orders and receipts.

## AI questions in your own installation

A Docker installation does not offer AI questions at the moment, even with a connected OpenRouter account. The service that buys data for keyword research deliberately does not open the key for AI models. AI visibility and agents keep using your OpenRouter account.
