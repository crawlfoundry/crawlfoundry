# Local rankings on a map

Local rankings shows where your website stands in Google at several points of an area, for example across a city. The **Organic** tab shows normal search results, the **Google Maps** tab the places of your business in Google Maps. [Maps as a background](installation.md#local-ranking-maps) are optional.

## Add a place

1. Select **Add a place** and search for a town, an address, coordinates or a postal code in Germany, Austria or Switzerland, for example `40822 Mettmann`. Your saved businesses are offered right away. The search is free and works offline on the server. After a typo it suggests similar names and never picks one by itself. The map shows every point. Drag the middle to move the grid. Points, radius, device, depth, country and language are behind **Change**.
2. Add up to 20 keywords, without the name of the town. Free suggestions come from your rankings, your lists in the keyword database and the domain overview.
3. Choose **Once**, **Weekly** or **Monthly**. You see the number of requests, the maximum price of one check and, for a schedule, the maximum of all checks together. **Measure now** buys exactly that with one click.

Each keyword and device counts once per grid point. A list without your website is a valid result. In Cloud, the maximum is reserved first. Missing or unreadable replies cost you nothing. The operator covers those supplier charges. We add up delivered points, round once and release the rest. Connect charges for every request the data supplier answered, even if the answer holds no readable result. With your own account, your provider may charge for every accepted request. Prices last up to five minutes. You can save the place and measure later.

[Places: GeoNames, CC BY 4.0](https://www.geonames.org/) · [License](https://creativecommons.org/licenses/by/4.0/). The server uses a filtered and combined copy of the town and postal code lists.

## Measure again

**Measure all** above the list measures every keyword of the place again, outside its schedule. Tick some of them to measure only those. The maximum price stands at the button and applies to your selection. Select the price to see quantity, unit price, payer, available balance and how long it is valid. The schedule stays as it is.

While it runs, the list and the map show every point as soon as its result arrives. You can leave the page. Only one check of a place runs at a time. If a delivery is interrupted, the maximum stays reserved until the original receipt has been found. Nothing is ordered twice.

You pause, change or remove a schedule at its place. The price shown when you edit or resume covers the remaining checks. Monthly checks use the last day of a shorter month and return to the original day when possible, even if you edit the schedule during the shorter month. Missed checks stay skipped. If the rate or the account changes later, the schedule stops. Confirm the new price to resume it.

If you keep the page open, a message tells you when the check has delivered results, even if the report arrives before the map updates.

## Read the list and the history

A scheduled grid only shows measurements for the same device, language, centre, radius, points and depth. Other measurements at the same place remain available separately.

Filters and sorting apply to the entire selected place. Every row is a keyword with its grid as dots. Green means position 1 to 3, blue 4 to 10, red not listed, grey without a result. **Avg. position** counts only points where your website was found. That is why the number of points on page one stands next to it. **Mostly first** names who leads at most points.

Under **More**, download the list as CSV. The file includes only measured keywords that match the filter.

The history above shows the average of all keywords, for one place or all of them, separately for web search and Google Maps. Each day counts the latest reading of the last 35 days, so places measured on different days do not make the line jump, and a large grid counts no more than a small one. A mark shows when keywords or the grid changed. The comparison starts at the most recent change.

The clicks beside it come from Search Console. Google counts them for the whole website, never for a place. The country is named only when all impressions are proven to come from it. If you manage the website, opening the page loads missing days free of charge, for up to 100 keywords and one year back. Google Maps has no click figures.

## See a keyword on the map

Select a keyword. The map shows your position at every point, with the list of points beside it. A point opens the results Google showed there, with yours highlighted.

- **Change** compares with an earlier check of the same points. A point without a result never counts as a loss.
- **Competitors** shows who is listed at how many points. Select one to see both of you on the map. Known directories and platforms can be hidden as portals. This costs nothing.
- **Next step** suggests checking again if any points lack a result. With full results you can create an Action Center task for points outside the top 10 or a missing page.
- All checks are listed below the map. Under **More** you download them as CSV or delete one.

## Measure Google Maps

1. Open the **Google Maps** tab and select **Choose a business**.
2. Paste the link to your business from Google Maps, short links work as well. This is free. You can also take a listing from an existing check or a saved business. A saved business that nothing measures any more is removed there with the bin. A search by name and town costs one request, its maximum price stands at the button.
   When a previous search matches the name, place and language, you can use its dated results or search again.
3. Choose keywords and repetition as for a place, then start.

The grid is placed around your business. Up to 20 listings are checked per point. "Not listed" means that your business was not among them. Such points are left out of the average.

## Compare profiles and answer reviews

The **Profiles** tab shows your listing on Google Maps beside up to four other businesses: rating, photos, categories, opening hours per week, details for customers and what is missing. Hover over the hours to see every day. Hours after midnight count towards the next day. Maps results with zero reviews show no star rating.

You can read saved reviews before loading the profile. The rating and review count each use the latest available figure. Check the dates beside the profile to see when each was collected.

- **Next steps** lists what to do first. Every step names its reason, such as the number of critical reviews without an answer.
- Two steps compare what the others offer: whether you are closed on Saturdays while they are open, and which details for customers you leave out, such as parking or contactless payment. Open one to see all rows and create a task from it.
- **What customers write about** shows the words Google finds most often in the reviews. Select one to see the loaded reviews that contain it.
- **Answer** opens a review with room for your answer to the customer. **Copy and open on Google** copies the text and opens the listing. Crawl Foundry publishes nothing there.
- Where available, **Write a suggestion** uses the review language and the brand, tone and rules confirmed under **Knowledge**. Check the payer and maximum first. Cloud balance cannot pay for drafts yet. With your own AI account, the provider can charge for an unusable attempt. The app discards promises of unapproved refunds, discounts or amounts. **Undo** restores your text. Read the draft before publishing.

**Update** loads profiles and the newest reviews for one price with a maximum. Values from the last 7 days are free.

## Import a measurement

With **Import a check** under **More** you add one keyword on one device at one point in time. The import buys nothing and opens none of the addresses. Keep every planned point in the file.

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
