# Import approved market data

An agency can prepare previously acquired domain and link data for one website. Each accepted snapshot becomes a separate copy. Selecting a local snapshot makes no external request or payment.

## In the app

1. Select the destination website. Open the target domain in [domain overview](domain-overview.md), competitor analysis or [backlinks](backlinks.md). Select the country, language, device and exact location. Include the snapshot date in the header range.
2. Choose **Get domain data** or **Get link data**. This option is hidden without a grant or with read-only access.
3. Check source, date and coverage, then choose **Save snapshot**. For previously imported data choose **Open saved snapshot**. After an interrupted response the app checks the existing receipt first.
4. Optionally choose **Find matching link data** or **Find matching domain data** to select a second snapshot for the same domain, market and day. Review how many are new and choose **Save selection**. Each has a separate receipt. If one fails, the other remains available. Check the saved count before retrying.

**Provided by the operator** distinguishes these snapshots from [manual imports](market-import.md). Only comparable observations support changes. One delivered row out of 42 keywords tells you nothing about the other 41.

## Prepare a catalogue as an operator

Use material that permits permanent storage for this website, including future authorized members and separately granted readers. Expiration prevents new imports. Saved copies remain until erased. Review access to the original files when rights change.

Create a private UTF-8 file named `market-library.json` without a BOM in the installation directory. Restrict it to the operator (mode 0600). For local development, put it next to `google.json` under the private `CrawlFoundry/developer` directory and restart the app after changes.

The example uses fictional IDs and a partial dataset. Substitute the organization, destination website and customer group IDs. Give each grant its own UUID. `expiresAt` is an exclusive upper bound in UTC milliseconds. `keepCopy` confirms permanent storage rights. Keep credentials out of the snapshots.

```json
[
  {
    "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
    "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
    "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
    "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
    "keepCopy": true,
    "expiresAt": 1893456000000,
    "bodies": [
      {
        "kind": "domainSnapshot",
        "domain": "shop.example",
        "date": "2026-10-12",
        "origin": "snapshot",
        "market": {
          "market": "AT",
          "language": "de",
          "engine": "google",
          "device": "mobile",
          "location": "Wien"
        },
        "source": "Index A",
        "sourceVersion": "1",
        "depth": 20,
        "partial": true,
        "total": 42,
        "rows": [
          {
            "phrase": "Rosen",
            "organic": [{ "position": 9, "url": "https://shop.example/rosen" }]
          }
        ]
      }
    ]
  }
]
```

Each file supports up to 500 snapshots and 32 MiB. Each snapshot supports 2,000 rows and 2 MiB. Use the existing [JSON formats](market-import.md#json). Verify date, device and market, flag partial coverage and omit the internal `delivery` field. The controller rejects ambiguous duplicates for the same assignment, source, version, origin, domain, market, depth, kind and date. An erased copy is suppressed for the same grant and unchanged content.

## Enable on a managed installation

Include `"marketLibrary":true` in the [complete selection](../deploy/templates/providers.md). The following example replaces all optional data sources with just the local catalogue. If you have other sources, pass the complete private file on standard input instead.

```sh
printf '%s' '{"marketLibrary":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

The controller checks the file and mounts a copy bound to the installation and origin for the app service alone. It adds no outbound connectivity. Reapply the selection to update the catalogue. To withdraw it, supply the remaining selection. Use `providers --home DIR --disable` only when removing all optional sources. You retain control of the original file.

## Fetch from an optional licensed source

Check the saved snapshots first. When a source is available, the dialog displays its hostname. Confirm **Fetch and save domain data for €0** or **Fetch and save link data for €0** to send the target domain, market and dates for that module. This saves the most recent matching snapshot, including partial results. A missing match leaves existing data unchanged. The other module requires its own confirmation. Opening or filtering a view never contacts this source.

For a managed installation include both `"external":true` and `"marketLibrary":true` in the complete selection. In the private grant above replace or supplement `bodies` with the following field. Use one HTTPS origin per website and module. Assign a unique high-entropy secret per entitlement. Only configure a source that charges nothing per lookup and allows permanent copies. Never put secrets in snapshot data. Rotate the secret at the source and reapply the private configuration to replace it.

```json
{
  "gateway": {
    "origin": "https://archive.example",
    "bearer": "REPLACE_WITH_RANDOM_PRIVATE_TOKEN",
    "kinds": ["domainSnapshot", "marketLinks"],
    "maximumCents": 0
  }
}
```

The [source and protocol](market-source.md) use a fixed path and reject chargeable responses. A single app process shares up to eight recent lookups for 60 seconds. Identical content under the same grant reuses its saved receipt even after restart. A deleted receipt blocks the same import. A new lookup may contact the source again after eviction or restart. This interface cannot purchase data.
