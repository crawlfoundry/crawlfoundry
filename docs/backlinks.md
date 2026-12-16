# Review backlinks

[Deutsch](de/backlinks.md)

Open **Backlinks** for the selected website. **Website links** contains its saved lists. Under **Domain imports**, choose an [imported snapshot](market-import.md) by domain, market and period. Both views use existing records. Neither starts a new measurement.

## From an overview to a record

1. Select the domain, a host, a directory or a page. The period limits first sightings and losses. Active links found earlier remain visible. For website lists, the period ends on the snapshot date. Domain imports use the current header window.
2. Open a count in link activity or a group such as a referring domain or anchor text. The top referring domain also shows the number of distinct source pages. Several anchors on one page count as one source page here.
3. In **Individual links**, select a **Source page**. Check the source, snapshot date, coverage, link attribute and both URLs. Choose **Only this source page** or **Only this destination** to see all matching links in the current scope. These filters match the full URL.

From **Domain overview** → **Backlinks**, choose **First seen**, **Lost**, **Referring domains**, **Anchor texts**, **Target pages** or **Links to 404 or 410**. The report opens on the same imported snapshot, market, device and period. In a link record, use **Only this referring domain** or **Only this anchor text** to see all matching observations in scope, including dated losses. The domain filter matches the exact host. The text filter distinguishes missing text from a literal label.

## Which links need attention?

- **404 or 410**. Expand the affected targets. Targets with more affected source pages come first. Open one to see conflicting or missing evidence as well. If one record reports HTTP 404 and another reports HTTP 200 for the same URL, check both before making changes. For website links, the HTTP evidence opens the saved site audit with its own check time.
- **Lost links in the upper third**. This filter shows dated losses where the imported authority score exceeds two thirds of its scale maximum. Check whether the former link still fits the source content. Scores on different scales stay separate. Missing values remain unknown.

## Interpreting the counts

The table under **Compare snapshots** counts active links. The differences below count each combination of source and target URL once. Two anchor texts for one pair remain visible as two records. A missing entry cannot establish a loss date. Partial snapshots cannot establish changes.

Choose **Compare referring domains** to see which hosts are present in just one snapshot. Moving a link to another page on the same referring host changes the URL pair while retaining that host. Open the host and then a source page to see the evidence from the relevant snapshot. Imports must agree on domain, market, language, device, location, source, version, delivery and origin.

**Export CSV** includes filtered rows in their current order. **Export selection** limits the file to the selected rows. Both include the source, snapshot date and size of the saved snapshot. For example, exporting one link from a sample of five out of 91 records keeps both five and 91 in the file. If the total for a partial snapshot is unknown, the field stays blank.
