# Import market data

If you have ranking or link data from another tool, you can import it for a website. An import buys nothing, opens none of the addresses and changes no tracked keyword. Everyone who can read the same area of the website sees it. Only import data you are allowed to store and share.

## Import a file

The buttons **Import domain data** and **Import link data** are in the view of a saved snapshot. Open an order under **Activity** and select its result. Links from Search Console have an import of their own on the **Backlinks** page, and so do [local rankings](area-tracking.md#import-a-measurement).

1. Choose the domain and the country, language, device and place. They must match the file. The period in the page head must include the day of the measurement.
2. Paste the data or choose a file in CSV, TSV or JSON. **CSV template** contains all columns.
3. Enter source, day and depth. Choose **Single measurement** for one day and **Historical data** for a point of an older series. Mark excerpts and split files as **Partial data**.
4. Check the preview and select **Save snapshot**. Every import becomes a snapshot of its own.

An incomplete list never proves that a ranking or a link has disappeared. If your domain is missing from a list with two results at a depth of 20, its position stays unknown. Only an empty list or all 20 positions prove that there was no result.

## CSV and TSV

Commas, semicolons and tabs are valid separators. Use a header row and a decimal point and put fields that contain the separator in double quotes. Unknown values stay empty. Addresses are public and contain no credentials, parameters or anchors.

```csv
keyword,position,url,absolute,volume,paid_position,paid_url,ai
rosen,9,https://shop.example/rosen,11,220,1,https://other.example/,own
tulpen,-,,,0,,,unknown
```

- One row per keyword. `-` as position means checked without a result.
- `absolute` also counts other elements of the results page.
- AI answers, snippets and local results use `own`, `other`, `present` (owner unclear), `absent` or `unknown`.

```csv
from,to,anchor,follow,first,lost,platform,status,authority_name,authority_value,authority_max
https://blog.example/artikel,https://shop.example/rosen,Rosen,1,2026-03-15,,Blog,200,Index,6.5,10
```

- `to` belongs to the domain or one of its subdomains. `status` is its HTTP status.
- Dates have the form `YYYY-MM-DD`. `follow` is `1` or `0`.
- A score of the linking page needs its name and its highest possible value.

## JSON

JSON contains the details of the snapshot itself. Sort several results of a keyword by position. An empty list means checked without a result, a missing one means unknown.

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

Link data uses `"kind": "marketLinks"`, no `depth` and instead of `rows` a list `links`.

```json
{
  "from": "https://blog.example/artikel",
  "to": "https://shop.example/rosen",
  "anchor": "Rosen",
  "follow": true,
  "first": "2026-03-15",
  "lost": null
}
```

A snapshot holds up to 2,000 rows and 1,900,000 bytes, a CSV or TSV file up to 524,288 characters. Split larger files and mark the parts as partial. For a check that found nothing, use an empty list and `"total": 0`.
