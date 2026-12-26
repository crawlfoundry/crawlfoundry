# Local rankings on a map

Local rankings shows where your website stands in Google at several points of an area, for example across a city. The **Organic** tab shows normal search results, the **Google Maps** tab the places of your business in Google Maps. [Maps as a background](installation.md#local-ranking-maps) are optional.

## Plan a measurement

1. Open **Local rankings** and select **Plan measurement**. Choose place, keywords, devices, grid and dates.
2. Check the price per run and in total. Every point counts once per keyword and device. One keyword on one device in the smallest grid is nine requests. Points and searches without a result are charged as well.
3. Confirm. **Save location** alone creates a draft and buys nothing.

For a single measurement set **Max. checks** to 1 and leave **Start later** off. A price is valid for up to five minutes. If the rate or the account changes later, the schedule stops with **Rate unavailable**. Check the price again under **Locations & schedules** and confirm it. If a delivery is interrupted, the maximum stays reserved until the original receipt has been found. Nothing is ordered twice.

## Measure again

The bar below the map measures a stored grid again, outside its schedule. Choose keywords and device. Next to the button you see quantity, unit price, payer, available balance and until when the price is valid. **Measure for at most …** buys exactly that, there is no second question. The schedule stays as it is.

While it runs, the bar shows the progress. You can leave the page. Points that are not measured are not charged. Only one measurement of a grid runs at a time.

## Read the map

A marker such as `>5` means that your website did not appear up to position 5. A dashed marker stands for an incomplete or missing measurement, a dash for none at all. Select a point to see the original results in order.

A share such as 3/8 counts only points that were checked deep enough. The history compares only the same coordinates with the same area, source and depth. A missing point never counts as a loss.

## Measure Google Maps

1. Open the **Google Maps** tab and select **Plan measurement**.
2. Choose your business. Paste the long address from Google Maps, which is free. You can also use a listing from an existing measurement or pay for a search by name and town.
3. Check grid and keywords, then price and maximum, and confirm.

The grid is placed around your business. Coordinates, market, device and maximum amounts are under **More settings**. Up to 20 listings are checked per point.

`>20` means that your business was not among the 20 listings delivered. Such points are no hit and are left out of the average. That is why the number of points where it was found stands next to it. A dash marks a point without a result, which is not counted at all.

Select a point to see the listings there. **Comparison with other businesses** shows the businesses that ranked at the front in the same measurement. This costs nothing extra.

**Last run** under **Locations & schedules** shows whether a measurement worked, why it did not and what it cost.

## Compare profiles and answer reviews

The **Profiles** tab shows your listing on Google Maps beside up to four other businesses: rating, photos, categories, opening hours and what is missing.

- **Next steps** lists what to do first. Every step names its reason, such as the number of critical reviews without an answer.
- **What customers write about** shows the words Google finds most often in the reviews. Select one to see the loaded reviews that contain it.
- **Answer** opens a review with room for your answer to the customer. **Copy and open on Google** copies the text and opens the listing. Crawl Foundry publishes nothing there.
- **Write a suggestion** drafts that answer in the language of the review, with the brand, the tone and the rules you confirmed under **Knowledge**. A text that promises a refund, a discount or an amount you did not confirm is discarded. The highest price and who pays stand beside the button. A balance is only charged for a usable text. With your own AI access the provider also charges an attempt without one. Your own text comes back with **Undo**. Always read the suggestion before you publish it.

**Update** loads profiles and the newest reviews for one price with a maximum. Values from the last 7 days are free.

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
