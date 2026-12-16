# Domain overview

[Deutsch](de/domain-uebersicht.md)

Open **Domain overview** on the website where the measurements are stored. Set the domain, market, language, device and period. **Analyze** reads saved evidence. Opening a result never buys a new check or creates a tracking schedule.

## Choose the evidence

The default view uses stored Google results. An external domain is evaluated only within those searches. The page shows the sample size and the observation dates. Search Console figures belong to the connected website and use Pacific dates.

Select a [domain import](market-import.md) to review its organic and paid results separately. Check the source, version, date, depth and coverage. A historical export and a snapshot you saved are separate series. Snapshots provided by the operator form separate series even when the source and version match. Traffic estimates and authority scales come from the import. The reporting interval for imported traffic is unspecified.

## Request individual data

Each module is a separate purchase with its own preview, receipt and reuse. Domain modules are **Totals**, **Monthly history**, **Top pages**, **Organic competitors**, **Keyword gap** and **Paid keywords**. Link modules are **Link profile totals**, **Link history**, **Anchor texts**, **Referring domains** and **Link targets**. They appear in Domain overview and on the Backlinks page. **Show** opens saved data in the selected period at no cost. **Add** or **Update** requests new data only after you confirm. If the operator has not enabled requests, the module says so.

- **Coverage.** A new request needs a domain without www and a period that includes today in UTC. Domain modules also need a nationwide market and the desktop view. Totals come from the data source. Lists are excerpts. Module data stays separate from your saved snapshots and from **History**. Paid keywords are saved as a separate domain snapshot with their own source.
- **Quantity.** Choose up to the operator's row limit. Totals contain one entry. A history requests the most recent completed months, twelve by default. Each month counts as one row. The operator limit applies to histories as well. Domain history starts in October 2020 and link history in January 2019. Missing months remain gaps. A monthly history has a higher base price and a higher price per month than the other domain modules.
- **Comparisons.** Under **Organic competitors**, select **Check gap to …** for a domain or enter a comparison domain. Each comparison domain is a separate purchase and saved entry.
- **Price and consent.** The preview shows the module, quantity, base and unit prices, payer, maximum amount and available budget. It reserves nothing and expires after at most five minutes. Close it without confirming to order nothing. An update can cost the full price even if the values are unchanged. **All orders** shows the receipt.

Search tables by keyword, domain, URL or anchor text and choose a sort order. Search and sort cover every saved row in the report, including rows on later pages. When you have a sample, only the saved rows are searchable. Missing values appear last. Searching is free.

- **Organic competitors.** Your own domain and its hosts never appear as competitors. **Overlap share** relates the shared keywords to the competitor's **Total keywords** and shows both counts. Without a matching total the share stays empty. Traffic and top 10 count only the shared keywords.
- **Monthly history.** **Keywords in positions 1–100** stacks the position groups per month. The note counts the months with position values. Missing months stay empty and incomplete months are marked **partial**.
- **Partial data.** A landing page whose address looks private, such as a path with an access token, is withheld unchanged and the report is marked **Partial data**.

## Select keywords and competitors

With write access to the website and the keyword module, a checkbox appears next to each keyword in the rankings of a domain import and in **Keyword gap**. Select up to 200 keywords. The selection persists across filters, searches, position groups and pages. The counter shows how many selected keywords are currently hidden. Another snapshot, market or website starts with an empty selection.

**Add keywords** opens the keyword dialog with the report's market. Only the terms are copied. Positions stay in the snapshot. Without **Track position** the terms go to the **Keyword database**. With it they appear under **Rankings** and existing tracking stays enabled. Selecting and copying buys nothing. A new check needs its own preview and consent.

With **Competitor analysis** enabled, select domains in **Organic competitors** for a comparison group of up to 20 domains. Domains already in the group stay checked. **Compare selection** opens the domain comparison. The local link contains the selected domain names.

## Delete saved data

Managers can delete a saved snapshot or module report with **Delete**. The dialog names the target and its version and lists the consequences.

- The receipt and the costs remain. Deleting costs nothing and refunds nothing. With direct supplier billing, requests already sent can still incur costs.
- Previous links, including links from receipts, stop working. Free reuse ends unless another saved snapshot matches the period.
- Domain schedules keep running. Pause them separately if needed.
- Deleting starts no new request. An identical new request needs its own preview and consent. After confirmation and settlement it is saved as a new snapshot, even with the same data. The deleted data does not come back.
- A deleted library snapshot is no longer offered for import. You can import your own file again.

## Trace traffic to keywords

Select **Est. keyword traffic** in the overview or on a date in **History**. **Rankings** opens with the organic results that contributed to that sum. The count shows how many organic matches have estimates. Zero is a reported estimate. **No traffic estimate** lists the remaining matches. The imported domain total can cover more keywords and can differ from the sum.

Select **Traffic up** or **Traffic down** to inspect changes. Expand a keyword to see both estimates, the difference and the landing pages. The comparison includes only keywords with an organic match and an estimate on both comparable dates. A move to another URL counts for the domain. Under **Pages**, both dates must have the same winning URL.

In **Keyword history**, switch from **Position** to **Est. traffic** to follow the same keywords across dates. Arrows now refer to traffic. Select a value for its evidence. A dash indicates missing coverage or a missing estimate.

## Check growth and changes

1. Select **History**. Each series groups the same domain, market, language, device, location, source, source version, origin and search depth. The series includes matching snapshots beyond the first page of the selector. Each history page displays up to twelve snapshots.
2. Expand **Keyword history**. Filter by movement, phrase or landing URL. Select a position to inspect the date, current and previous landing pages and saved results. The movement filter covers the displayed dates.
3. Use a position group or a change count below the matrix to open its keywords in **Rankings**. For each day, compare the checked count with the imported count before interpreting a change.

Changes use the preceding complete snapshot on an earlier date within the period. Both snapshots must contain a usable organic result for that keyword. A partial snapshot can show positions without generating gains or losses. Missing months stay empty. A dash means no reading. A question mark means the result list is incomplete. At depth 20, `>20` requires an explicitly recorded miss or all 20 positions without a match.

An export lists only keywords where the domain appeared. Two complete snapshots in the same series can therefore contain different keywords. In that case the date shows **Changed keyword set** with both counts. Expand it to see the terms only in the earlier export and the terms only in the newer export, each with its own position or recorded miss. These terms are not ranking gains or losses. Confirmed movements stay under **Entered** and **Dropped out**. Paid results and partial snapshots are not part of this comparison.

Net change equals entries minus losses among comparable keywords. Average movement is the mean absolute position change among keywords ranked on both dates, including unchanged positions. For example, a rise of four places and one unchanged rank produce an average movement of two places.

## Inspect landing pages and links

**Pages** counts improvements for a URL only when it was the best result on both dates. Expand **Landing page changes** to see the old and new URLs, newly ranked pages and confirmed losses. The search also finds earlier URLs and displays the matching groups. A switch can mean that another URL now ranks higher.

On your own domain, **Backlinks** can show your latest saved website list. A domain import can be selected separately. Select a leading referring domain or anchor text to see its active source and target URLs. **Open backlinks** opens the same saved list for a [full inspection](backlinks.md).

**Tracked keywords** uses [measured UTC days](rank-trends.md) in the chosen period. Select an improvement or decline to inspect the corresponding rankings. A [recurring check](ranking-schedules.md) requires separate approval.

## Schedule domain snapshots

Managers can plan the standard domain snapshot under **Domain schedules**. Modules cannot be scheduled. Choose weekly or monthly checks, 2 to 12 dates, the first UTC time and the maximum rows. All dates must fall within the operator's rate validity. The free preview shows the dates, the maximum per check and the total limit. Confirm the paid schedule explicitly. Missed checks are skipped. Pause or end the schedule to stop future checks. Requests already sent can still incur charges. Resuming needs a new confirmation and earlier requests still count towards the total.
