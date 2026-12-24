# Local rankings on a map

Local rankings shows where your website stands in Google at several points of an area, for example across a city. It covers normal search results. Rankings in Google Maps are not part of it. [Maps as a background](installation.md#local-ranking-maps) are optional.

## Plan a measurement

1. Open **Local rankings** and select **Plan measurement**. Choose place, keywords, devices, grid and dates.
2. Check the price per run and in total. Every point counts once per keyword and device. One keyword on one device in the smallest grid is nine requests.
3. Confirm. **Save location** alone creates a draft and buys nothing.

For a single measurement set **Max. checks** to 1 and leave **Start later** off. A price is valid for up to five minutes. If the rate or the account changes later, the schedule stops with **Rate unavailable**. Check the price again under **Locations & schedules** and confirm it. If a delivery is interrupted, the maximum stays reserved until the original receipt has been found. Nothing is ordered twice.

## Read the map

A marker such as `>5` means that your website did not appear up to position 5. A dashed marker stands for an incomplete or missing measurement, a dash for none at all. Select a point to see the original results in order.

A share such as 3/8 counts only points that were checked deep enough. The history compares only the same coordinates with the same area, source and depth. A missing point never counts as a loss.

## Import a measurement

With **Import** you add one keyword on one device at one point in time. The import buys nothing and opens none of the addresses. Keep every planned point in the file.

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

- `domain` must match the website. Up to four other domains fit in `rivals`. Subdomains belong to their domain.
- `observedAt` is the time in UTC milliseconds and lies in the past. `device` is `mobile` or `desktop`.
- `radiusM` is 1 to 100,000 metres, with 1 to 225 different points inside the circle. `depth` is 1 to 100.
- `urls` lists the public results from position 1 without gaps, without parameters or anchors. `null` means that there is no measurement.
- The file may have up to 1,000,000 bytes.

A stored measurement cannot be changed. To correct it, a manager deletes it and you import the corrected file.
