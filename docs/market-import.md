# Import market data

[Deutsch](de/marktimport.md) · [Review backlinks](backlinks.md) · [Domain overview](domain-overview.md) · [Operator catalogue](market-library.md)

Open **Domain overview** or **Backlinks** in the website you want to use for storage. Search for a domain and select the country, language, device and location. Set the header period to include the observation date. Choose the import button, then paste text or select a UTF-8 file. Review the date, source, website and row count before saving. Save creates a separate record. Anyone who can read the corresponding module on the website can view it. Only import data you are entitled to use and share.

Importing does not purchase data, alter keyword tracking or fetch a URL. An estimate of traffic is distinct from measured clicks. No external costs are inferred. Use a single measurement for a dated snapshot and history for a record from a historical series. Keep **partial** selected for a sample, a cut-off export or a file split into parts. The automatic comparison uses the latest earlier complete record in the selected window with matching domain, market, source, source version, origin and depth. An incomplete list cannot establish that a link disappeared.

## Check results and add keywords

When a list includes two results at a depth of 20 and omits your domain, **Unknown result** means its position cannot be determined. **No match** requires an explicitly empty list or all 20 positions. Organic and paid results are evaluated separately. Gaps and overlap use only terms with known results for both domains. An exclusive ranking requires known results for every selected domain.

Open **Rankings** or **Opportunities** in the domain overview. Select up to 200 keywords and choose **Add keywords**. Review the destination website, market, device and location. Only the selected phrases are suggested. Positions and metrics for the domain you examined stay in the import.

Choose **Preview** and **Save selection** to add the terms to your keyword database. To see the terms under **Rankings**, select **Track position** before previewing. Existing tracking stays enabled. Saving is free. New checks and recurring campaigns require separate confirmation.

## Compare competitors

In the overview, choose up to 20 competitors from the organic matches. **Compare selection** opens the same market, device, location, period and snapshot in the comparison. The local link includes the selected public host names. Search phrases stay out of the link.

Suggestions count confirmed gaps where a competitor ranks and your domain is absent at the checked depth. In **Shares**, open a percentage, **Shared** count or **Gaps** count to inspect keywords by intent and follow the ranking URLs. **Compare with** sets the reference for shared keywords and gaps. **Exclusive in this group** requires confirmed absence for every other selected domain. Missing results in sparse lists stay unknown. Shares describe matches in the sample, so you cannot infer market share from them.

In the **Scatter plot**, domains with identical values share a point. The horizontal axis counts keywords matching each domain. The vertical axis counts keywords that also match the reference domain. The table shows how many keywords were checked for each domain and for both together. Overlap uses terms with known results for both domains and at least one match. Counts describe the current selection or, for saved search results, the displayed page.

Open **Rank matrix** to compare earlier and current positions. A dash means no match in the checked range. A question mark means the result is unknown. **Page changes only** shows terms where two comparable readings identify different leading URLs for the same domain. Open **Page change** to inspect both URLs. A different landing page alone does not establish a ranking loss.

## CSV or TSV

Download the template for the full column list. Use commas, semicolons or tabs, a header row and a decimal point. Enclose fields containing the separator in double quotes. Leave unknown values blank. Use only public URLs with no credentials, query strings or fragments.

```csv
keyword,position,url,absolute,volume,paid_position,paid_url,ai
rosen,9,https://shop.example/rosen,11,220,1,https://other.example/,own
tulpen,-,,,0,,,unknown
```

Use one row per keyword. Enter a position within the checked depth and a URL, or `-` for no result up to that depth. Supply organic and paid placements independently. The absolute position includes other elements on the results page. For AI overviews, snippets and local results use `own`, `other`, `present` (ownership unclear), `absent` or `unknown`.

```csv
from,to,anchor,follow,first,lost,platform,status,authority_name,authority_value,authority_max
https://blog.example/artikel,https://shop.example/rosen,Rosen,1,2026-03-15,,Blog,200,Index,6.5,10
```

A link target must belong to the selected domain or a subdomain. Dates use YYYY-MM-DD. Enter `1` for follow or `0` for nofollow. The HTTP status describes the destination. Supply the referring page's score only with its name and upper bound.

## JSON

JSON carries its own metadata. Change the example date to your observation date. For multiple results per term, sort each group by increasing position. An empty array records a checked group with no results. An omitted group is unknown.

```json
{
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": {
    "engine": "google",
    "market": "DE",
    "language": "de",
    "device": "desktop",
    "location": null
  },
  "date": "2026-03-30",
  "origin": "history",
  "source": "Export",
  "sourceVersion": "1",
  "partial": true,
  "depth": 20,
  "rows": [
    {
      "phrase": "rosen",
      "organic": [
        { "position": 2, "url": "https://other.example/" },
        { "position": 9, "absolute": 11, "url": "https://shop.example/rosen" }
      ],
      "paid": []
    }
  ]
}
```

See [domain data](../packages/contracts/src/market-snapshots.ts) and [link data](../packages/contracts/src/documents.ts) for the formats. Each file can contain up to 2,000 records. CSV and TSV allow 524,288 UTF-16 code units. The input and the complete encoded save request must each fit within 1,900,000 UTF-8 bytes. For a measured empty set, use JSON with `total: 0` and an empty `rows` or `links` array.
