# Local tracking

[Deutsch](de/gebietsmessung.md)

Open **Local rankings** for a website and select the period in the header. Choose **Import**, paste JSON or choose a UTF-8 file, then review and save it. Each import records one keyword and device at one point in time. Keep every planned coordinate in the file, including locations without results.

The map uses the imported coordinates and distances from the centre. A background map is optional. Paid map images require separate confirmation. Imports never open result URLs or create orders, campaigns or ordinary ranking observations. A local pack in a single search provides no evidence about the rest of the area.

## Schedule measurements

For one measurement set **Max. checks** to **1** and leave **Start later** unchecked. One keyword on one device in the smallest grid results in nine lookups. Review the price and confirm activation. **Save location** only creates a draft. **Complete** means that all checks have been admitted. Check the saved results for each point separately.

A price preview lasts up to five minutes and expires with the tariff if sooner. Consent applies once to this session, selection, pricing and account. After expiry, a change or a conflict, review and confirm a fresh preview. Reopen the dialog when resuming. Older clients without offer IDs must update before activating or resuming a paid schedule. Existing schedules can still be paused or ended.

On a self-hosted installation with a direct DataForSEO account, choose **Plan measurement**. Set keywords, devices, grid and dates. Check the price per run and for the entire series. Each point counts once per keyword and device. The result measures organic Google rankings at each location. Google Maps rankings are outside the scope of this measurement.

Before purchase the worker checks the account, rate, permissions and budget. If you see **Rate unavailable**, check the account settings and confirm the current price again under **Locations & schedules**. The update also pauses previously active plans without a recorded account binding until you approve them again.

If delivery is interrupted, the worker looks up the original receipt without placing another order. While the outcome remains unclear, the reserved maximum still counts against the budget. The measurement identifies points with missing results.

## File format

This synthetic example illustrates the [contract](../packages/contracts/src/area-measurement.ts). Replace it with authorised observations for your website. The example time is 30 March 2026 at 12:00 UTC.

```json
{
  "kind": "areaMeasurement",
  "domain": "shop.example",
  "rivals": ["market.example"],
  "phrase": "Blumenladen",
  "market": {
    "engine": "google",
    "market": "DE",
    "language": "de",
    "device": "mobile",
    "location": "Mitte"
  },
  "observedAt": 1774872000000,
  "source": "Export",
  "sourceVersion": "1",
  "center": { "lat": 52.51, "lon": 13.4 },
  "radiusM": 1000,
  "depth": 3,
  "points": [
    {
      "lat": 52.513,
      "lon": 13.4,
      "urls": ["https://market.example/", "https://shop.example/", "https://other.example/"]
    },
    { "lat": 52.507, "lon": 13.4, "urls": null }
  ]
}
```

- `domain` must match the website. Add up to four independent domains in `rivals`. A domain includes its subdomains. Overlapping domains are rejected.
- Use the country and language supported by [website settings](../packages/contracts/src/settings.ts), `google`, `mobile` or `desktop`, and the area name in `location`. Enter the source and its version consistently. `observedAt` is the UTC Unix time in milliseconds and cannot be in the future.
- Supply latitude from −90 to 90 and longitude from −180 up to but excluding 180 in decimal degrees. Use longitude zero at the poles. The radius is 1–100,000 metres. Provide 1–225 distinct points inside or on the circle. The map uses spherical distances.
- Enter the target depth from 1 to 100. At each point, provide a contiguous list of distinct public HTTP(S) result URLs from position 1 through the last checked rank. Omit credentials, ports, query strings and fragments. Use `null` for missing results. An empty array or a sparse list cannot establish absence. The file and the normalised body must each fit in 1,000,000 UTF-8 bytes.

## Reading the map and history

Select an area, keyword, device, observation time, domain and distance band. Choose any marker or use the point selector to inspect coordinates, checked depth and the original results in rank order. A dashed marker indicates incomplete or missing evidence. A value such as `>5` means the domain was absent through position 5. A dash means no usable measurement.

Coverage counts points checked to the full target depth over all planned points. For each top group, divide the number of points with a matching domain in that group by the number checked through the required depth. For eight complete checks through rank 10 and two missing points, three top-3 hits and six top-10 hits give **3/8**, **6/8** and **8/10** coverage. A further partial check through rank 3 affects only the top-3 share. Changing the distance filter recalculates all denominators.

History uses the same area, source and version, target depth and search context. The comparison uses only identical coordinates checked sufficiently on both dates. A missing point cannot establish a loss. The catalogue and long histories are paginated by 25 measurements, newest first.

Website users with interactive keyword access can read the original URLs and coordinates. Editors can import. Only users with management permission can delete. A saved measurement is immutable. To correct it, delete the original and import the corrected file as a new record.
