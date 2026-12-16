# Local tracking

[Deutsch](de/gebietsmessung.md)

Open **Local tracking** for a website and select the period in the header. Choose **Import area measurement**, paste JSON or choose a UTF-8 file, then review and save it. Each import records one keyword and device at one point in time. Keep every planned coordinate in the file, including locations without results.

The map uses the imported coordinates and distances from the centre. It does not contact a map service or open result URLs. Imports never create orders, campaigns or ordinary ranking observations. A local pack in a single search provides no evidence about the rest of the area.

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
