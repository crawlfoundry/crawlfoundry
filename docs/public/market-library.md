# Provide your own market data

Operators who have already bought or licensed ranking and link data can offer it to a website. A member saves a copy with one click. This costs nothing and contacts nobody. The option appears only for websites you have released data for.

## For members

In the view of a saved snapshot select **Get domain data** or **Get link data**. Check source, day and coverage and choose **Save snapshot**. With **Find matching link data** you add the links of the same domain, market and day. **Provided by the operator** marks these snapshots, so they stay apart from [imported files](market-import.md).

## Prepare the catalogue

Only use data that may be stored permanently for this website, including for members who join later. The end of a release stops new copies. Copies already saved remain until someone deletes them.

Create `market-library.json` in the folder of the installation as UTF-8 without a BOM, readable only by you (mode 0600). The IDs are examples. Give every release its own UUID. `expiresAt` is the end in UTC milliseconds, `keepCopy` confirms the right to store the data permanently.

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

`bodies` uses the [JSON formats of the import](market-import.md#json). A file holds up to 500 snapshots and 32 MiB, a snapshot up to 2,000 rows and 2 MiB. Two snapshots with the same source, version, domain, market, depth and day are refused. A deleted copy is not offered again.

## Switch it on

Add `"marketLibrary": true` to your [selection of sources](providers.md#choose-sources-with-a-private-file) and apply it again. The command always replaces the whole selection. If the catalogue is your only source, this is enough:

```sh
printf '%s' '{"marketLibrary":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

The installation works with a copy and opens no connection to the outside. Apply the selection again after every change to the file. To switch the catalogue off, apply the selection without it.

## Connect a licensed source

Instead of a file you can connect a service that delivers saved snapshots over HTTPS. It must not charge for a request and must permit permanent copies. Put `gateway` next to `bodies` or in its place and also set `"external": true` in the selection.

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

Use one address per website and kind and a random token of its own for every release. The dialog names the host. Only **Fetch and save domain data for €0** or **Fetch and save link data for €0** sends domain, market and period. Answers that cost money are refused.

The service answers `POST /v1/market/latest` with the header `Authorization: Bearer <token>`.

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
  "from": "2026-01-01",
  "to": "2026-01-31",
  "maximumCents": 0
}
```

It returns `{"maximumCents":0,"body":…}` with the latest matching snapshot or `null`, at most 2 MiB. Requests carry an `Idempotency-Key`. The source code contains a small example service, `tools/market-source.ts`. It serves files from the folder in `CF_MARKET_SOURCE_DIR`, one per domain such as `shop.example.json`, to everyone with the token in `CF_MARKET_SOURCE_TOKEN`. It listens on `127.0.0.1:8787`, so put a reverse proxy with HTTPS in front of it.
