# Buy SEO data

Rankings, search results, keyword metrics, domain analyses and backlinks come from DataForSEO. If you host Crawl Foundry yourself, you can use [Connect](connect.md) or your own provider account. You can [set up your own account under **Settings** → **Operator** → **Providers**](providers.md). [SE Ranking can deliver keyword metrics as well](providers.md#two-suppliers-of-seo-data). This page explains quotes and receipts, the account in a file and the connection of a gateway of your own.

Before you start, make sure that you may store the results for the customer. If you use your own account, compare the [rates of your account](https://docs.dataforseo.com/v3/appendix/user_data/) with the first quote.

## DataForSEO in Cloud

Open **Settings → Operator → Providers → SEO data for Cloud**. The status shows whether the app received a rate card. The market worker holds the password. Prepare the [Cloud rate card](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md#enable-keyword-metrics) for the approved account. To share a DataForSEO account, choose **One login for Cloud and Connect**. The services share the supplier balance and password. Set limits and permissions independently.

1. Use a private operator terminal in the protected Linux profile directory (0700, files 0600). Set `PROFILE` to the absolute path of this directory and run the displayed command from the directory containing `cf.mjs`. A Cloud-only DataForSEO account requires `cloud-card`. For SE Ranking, put only the agreed `account`, `basis`, `credits` and `eurPer1000Units` in `cloud-ranking-terms`.
2. Copy the one-time code only from your own terminal. Enter it with the new API credentials in settings. The browser encrypts them locally. Paste only the encrypted response into the same terminal. Close the dialog afterwards.
3. The tool writes a new file ending in `.next` and leaves the active file intact. Check the target and account. Back up and verify recovery before activation. For a shared login use `dataforseo.next` to [prepare both service profiles](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md#enable-keyword-metrics). For a Cloud-only account install the reviewed file as `cloud-supplier` and apply the **complete** provider selection including `cloudMetrics`. Retain existing sources. For SE Ranking use the prepared file for the preview below. A purchase requires separate confirmation.

## Provider access for Connect

Open **Settings → Operator → Crawl Foundry Connect**. For a shared login follow the steps above. For a separate account use the private sales profile `connect-relay` and the matching Connect code. Follow the [Cloud procedure](#dataforseo-in-cloud). Rotation preserves account identity, signing material and other suppliers. Install the reviewed file after backup and restart the relay in a maintenance window. Initial setup or a new purchasing account requires an [approved sales profile](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md). A pairing-only relay has no sales account.

## Reports with no matches

If the supplier confirms there are no matches, Crawl Foundry saves the empty report. The supplier may still charge the request fee. You can reuse the report while it is current without buying it again. If the supplier returns matches without a total, you can still see those matches.

## When a data request fails

If the supplier refuses access or the account has too little credit, the operator can open the supplier from the message. Hover over the link to see its name. The link follows the original order even after a change of supplier. Only the signed-in operator of the installation sees it, and only for purchases on their own account.

## SE Ranking keyword metrics in Cloud and Connect

The operator uses a separate account and key for each channel. Keep the private file and agreement on the operator's host. Cloud needs the Cloud market worker. For Connect set `seranking` with `account` and `apiKey` in the operator's `connect-relay` secret and set the monthly limit with `limit-connect`. Customer installations receive only the signed tariff and the requested figures.

1. Prepare private JSON with `account` (stable account name), `apiKey`, `eurPer1000Units` (positive EUR amount as text, up to seven decimals), `basis` and `credits` (positive integer). Use the contractual number of credits per answered export (`export`) or per returned keyword including explicit misses (`row`). Leave sales closed if neither rule is confirmed.
2. Run the first command for a free preview. Add its `maximumCents` and `validUntil` to the private file. The second command buys one German keyword export at the operator's expense. A successful answer records the consumption, price and receipt and closes sales. Check any missing reply with the supplier before trying again.
3. Record the written agreement for `seranking`, the channel, the returned `accountHash`, product `keywordMetrics` and use `wallet`. Connect also needs `connect`, `app` and `export`. Open sales explicitly. For Connect use `connect` in both probe commands, the agreement and the sales command.

```sh
node cf.mjs probe-seranking --home DIR --channel cloud < private.json
node cf.mjs probe-seranking --home DIR --channel cloud --confirm < private.json
node cf.mjs record-agreement --home DIR --receipt FILE --confirm < agreement.json
node cf.mjs open-sales --home DIR --channel cloud --supplier seranking --confirm
```

Close sales with `close-sales` before changing the key, account or tariff. Repeat the probe and reopen sales. A new account needs its own agreement. The maximum is reserved once. Only verified answers count, with 50% added in Cloud or 40% in Connect, rounded up once to cents. The rest returns to the payer. An unclear request is never resent. Its reservation is released after 24 hours. Changes in the supplier balance never count as a receipt.

## Quote and purchase

Look at stored results and [licensed data](market-library.md) first, because every refresh costs the full amount, even if nothing has changed. A quote reserves no money. It shows base fee, unit price, quantity, estimate and payer and is valid for up to five minutes.

- In Cloud, your organization pays from its balance. With Connect, you pay from the balance at Crawl Foundry. In both cases you pay at most the amount shown.
- With your own provider account, the provider invoices you directly. The euro amount is a budget estimate based on your exchange rate, rounded up to a full cent. The provider does not cap the invoice per request.
- A simulation uses no real funds. Receipts show who paid at the time of purchase, even if you change accounts later.
- Row limits are upper bounds. Ranking keywords order 500 rows by default, other lists 100, domain history 18 months and backlink history 12 months. Nothing is ever loaded beyond that automatically.
- Right before sending, Crawl Foundry checks rates and credit of the account. If something does not match, the order stops before it costs anything.
- The daily limit follows the UTC day. Keyword orders also have a limit over the last 24 hours, so a new order can be blocked although the day still has budget.
- A schedule runs weekly or monthly with 2 to 12 runs. It needs its own approval with a maximum per run and in total. You can pause or end it at any time. Requests already sent are settled under the original terms.

Rankings are bought with a depth of 10 to 100 positions in steps of ten. Google sometimes shows fewer results. The page then shows the depth that was really measured.

New ranking orders and schedules also pay for one more result page per keyword, which protects against shortened lists. If a keyword suddenly disappears, it may be measured a second time. The quote lists both as separate items and its maximum includes them. A second measurement that is not needed costs nothing.

## After an interruption

Open **All jobs** and look at the original order. Crawl Foundry never sends a paid request twice. The following costs apply to your own provider account. With Cloud or Connect you pay only for delivered data.

| State                    | Costs                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stopped before sending   | None                                                                                                                                                        |
| Receipt found, data lost | The amount stays and the delivery counts as failed.                                                                                                         |
| No receipt               | Unknown. The budget stays reserved for up to 24 hours. After that the highest price counts as spent until the receipt has been [checked](invoice-check.md). |

The service looks for late receipts for up to 30 days. While the budget is reserved, the same data cannot be bought again. Afterwards you can buy it with a new quote. The supplier may still bill the original order, so you may pay twice. Settle the original order before you change the account. After a restore, enter the account again.

## Account in a file

Use a file if the account may serve only one website or only some kinds of data. An account saved under **Providers** takes precedence. Save the file as `DIR/market-supplier.json` with mode 0600 and up to 16 KiB and add `"external": true` and `"marketSupplier": true` to your [selection of sources](providers.md#choose-sources-with-a-private-file). All values below are examples.

```json
{
  "provider": "dataforseo",
  "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
  "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
  "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
  "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
  "keepCopy": true,
  "login": "operator@example.invalid",
  "password": "replace-locally",
  "priceVersion": 1,
  "validUntil": 1798761600000,
  "dailyBudgetCents": 500,
  "eurPerUsd": "0.95",
  "keywords": true,
  "domainSnapshot": { "rows": 50 },
  "marketLinks": { "rows": 50 }
}
```

- `grantId` is a UUID of your own for the permission to store the data. Keep it and the login when you change the password.
- `keywords` allows metrics, search results and scheduled rankings. `domainSnapshot` allows domain analyses, `marketLinks` backlinks, each with 1 to 1,000 rows per order. Leave out what is not permitted. AI answers from Google are not available with a file. They need the account under **Providers**. Answers from the ChatGPT and Gemini apps are not available as long as a file is set up, not even with an account under **Providers** next to it.
- From `validUntil` on, in UTC milliseconds, there are no new orders. Check the rates before you extend it and raise `priceVersion` when they change.

After a change, run the `providers` command again and check `services.market` in the status output. Settle open orders first.

## Answers from the apps

With the AI answers switched on, the account under **Providers** also orders answers from the ChatGPT and Gemini apps for scheduled runs. Before every order Crawl Foundry reads the price list of the account for free. It must name 0.0012 US dollars per question in the standard queue and 0.0024 US dollars with priority. With another price or an unreadable list nothing is ordered. The questions wait for at most six hours and cost nothing. An agreement for the hosted service names this product as `visibility_app`.

## Your own gateway

A gateway of your own can deliver market data in the format of Crawl Foundry. The file then contains `origin` (HTTPS), `bearer` and `simulated` instead of `provider`, `login`, `password` and `eurPerUsd`. `domainSnapshot` and `marketLinks` also need `maximumCents`.

```http
POST /v1/market/orders HTTP/1.1
Authorization: Bearer <secret>
Idempotency-Key: <order UUID>
Content-Type: application/json

{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": { "engine": "google", "market": "AT", "language": "de", "device": "mobile", "location": "Wien" },
  "from": "2025-03-01",
  "to": "2025-03-31",
  "keepCopy": true,
  "priceVersion": 4,
  "maximumCents": 75,
  "rows": 200
}
```

The order UUID is also the `Idempotency-Key` and stays the same for every attempt. `GET /v1/market/orders/{id}` reads the state. Answer with exactly one JSON object.

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "pending" }
```

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "failed", "chargedCents": 0 }
```

```json
{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "state": "complete",
  "chargedCents": 57,
  "priceVersion": 4,
  "keepCopy": true,
  "body": {
    "kind": "domainSnapshot",
    "domain": "shop.example",
    "market": {
      "engine": "google",
      "market": "AT",
      "language": "de",
      "device": "mobile",
      "location": "Wien"
    },
    "date": "2025-03-31",
    "origin": "snapshot",
    "source": "Example",
    "depth": 10,
    "partial": true,
    "total": 7,
    "rows": [{ "phrase": "Rosen", "organic": [{ "position": 3, "url": "https://shop.example/rosen" }] }]
  }
}
```

Domain, market and period must match the order, the body may have up to 2 MiB and `partial` marks incomplete data. `chargedCents` is a whole amount within the approved maximum.
