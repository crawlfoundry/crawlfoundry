# Connect data providers

Rankings, market data and AI answers come from external providers. The operator of the installation connects them once under **Settings** → **Operator** → **Providers**. The accounts then apply to every organization and website. You can also buy SEO data [from your balance at Crawl Foundry](connect.md) instead. With your own accounts you pay the providers directly. Crawl Foundry adds no charge, but every purchase shows its maximum before you approve it.

## Add an account

1. Open **Settings** → **Operator** → **Providers** and select **Set up** next to the provider.
2. Enter the key and the limits. DataForSEO also needs the areas you want to use.
3. Select **Test connection**. The test is free. It confirms the key, not every single model.

| Provider                                     | Used for                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| DataForSEO                                   | Keyword data, search results, rankings, domain analysis, backlinks, Google AI Overview and AI Mode |
| SE Ranking                                   | Second source for keyword metrics, keyword ideas, domain data and backlinks                        |
| Autocomplete                                 | Keyword suggestions                                                                                |
| OpenAI, Google Gemini, Anthropic, Perplexity | AI visibility                                                                                      |
| OpenRouter                                   | AI visibility and agents                                                                           |
| Chrome UX Report                             | Real loading times of Chrome users, free                                                           |
| Bing Webmaster Tools                         | Search, index and links at Bing, free                                                              |

Changes apply immediately, to scheduled checks within 15 seconds. Only autocomplete needs a restart. Keys are stored encrypted and never shown again. The page shows at most their last four characters. Members, organization owners and API keys cannot read or change providers. If you change a login or a gateway address, enter the secret again.

## Connected programs

Programs connected through [MCP](mcp.md) or the [REST API](rest-api.md) can only buy with your own DataForSEO account, and only read what it bought, after you confirm that your contract allows it. Open DataForSEO under **Settings** → **Operator** → **Providers**, tick **Connected programs may read purchased data and buy more** and save. This works at any time, and you do not enter the access again. If the box is still empty when you connect a program that may buy, the page says so and opens the same window right there.

- Only the administrator of the installation can tick or clear it, signed in to the app. The events under **Settings** → **Operator** → **System** name who did it and when.
- Ticked, programs also read what this account bought earlier. The rights of each connection still apply.
- Cleared, programs read none of it and buy nothing, not even from a preview they already have. Their schedules pause at the next run, and only a person can resume them. Orders already sent are delivered and charged as usual.
- It belongs to this account. A new login, removing the provider or restoring a backup clears it. A new password does not.
- If SE Ranking is connected as well, it has a box of its own in its window. One box never opens the data of the other provider. SE Ranking has no login, so a new key clears its box, and what the earlier key bought stays in the app.
- Reports, shared links and exports by people stay as they are.

While the installation buys SEO data through [Connect](connect.md), there is no such box. The agreement of Crawl Foundry decides then.

## Free accesses

These two accesses cost nothing and therefore have no limit in euros. Without them the features are off, and the app says what is missing.

- **Chrome loading times:** Enable the **Chrome UX Report API** in the Google Cloud console and create an API key under **APIs & Services → Credentials**. Restrict it to this API. Google allows 150 requests per minute and project, Crawl Foundry stays at 120 at most. [Google describes the steps](https://developer.chrome.com/docs/crux/api). [Real loading times of Chrome users](site-audit.md#real-loading-times-of-chrome-users) explains the values.
- **Bing Webmaster Tools:** Create an OAuth client there and enter client ID and client secret. [This is how](bing.md#for-operators).

[IndexNow](index-now.md) needs no access from the operator. The proof is a file on the website itself.

## Two suppliers of SEO data

You can connect SE Ranking beside DataForSEO. With only one of them there is nothing to choose, and the hint of a value names its supplier and date.

1. Open **Settings** → **Operator** → **Providers**, select **Set up** next to SE Ranking and enter the API key. Under **Price and limit** enter what 1,000 credits cost in your contract and your limits per day and month.
2. Save. Crawl Foundry then checks the access for free.
3. The table of both suppliers now shows who delivers first for each kind of data. The first one connected leads until you choose. You change it with one click. It costs nothing and applies from the next request.

The supplier that delivers first is asked first. For keyword metrics the other one is asked once for what the first one has no value for. Keyword ideas, domain data and backlinks come from one supplier per purchase. You see one price with one maximum and pay only for what arrives. Each supplier has its own receipt.

- Hover over a value or reach it with the Tab key to see its supplier and date. If both have a value, the table shows the range below. Values are never averaged.
- Both rate difficulty on their own scale. A value of the other supplier says **other scale**, is sorted behind the others and does not count towards the average.
- The filter **Supplier** shows only the values of one of them. Sorting, totals and exports follow it.
- The page of a keyword, the domain overview and the backlinks compare both. If one side is missing, choose **Get further values to compare**. The preview names what is already there and costs nothing, the maximum and what is left of today's limit. Afterwards you switch between DataForSEO, SE Ranking and both at the same place.
- Domain data of SE Ranking exist for whole domains and countries, not for a folder, a page, a town or mobile devices. It delivers no list of the pages that are linked to and no gained or lost domains, so these stay with DataForSEO. Authority is a scale of its own and is never averaged.
- For backlinks you choose how many rows each list may have. The maximum follows that choice.
- SE Ranking names no currency for the cost per click, so the field stays empty.
- Connected programs read values of SE Ranking and buy its keyword metrics and keyword ideas only with the [box in its window](#connected-programs). Its domain data and backlinks are bought in the app only.

## Limits

DataForSEO has a limit per day and per month, every AI provider one per month. The limits cover all websites together, and 0 blocks every paid request. Before each request Crawl Foundry reserves the maximum, so purchases at the same time cannot exceed the limit together. An unclear answer keeps the amount reserved until you [check it against the invoice](invoice-check.md).

A model used through OpenRouter counts towards the OpenRouter limit, even if its maker is also connected directly. A new login, exchange rate or area changes the prices. Get a new quote afterwards and check your schedules.

## Web search for AI answers

AI answers use web search if the model supports it. [AI visibility](visibility.md) lists the supported models. The page **Providers** has no switch for it, but the API has.

1. Read `GET /api/v1/operator/providers` and keep `kind`, `version` and the complete `settings` of the provider.
2. Set `settings.webSearch` to `true` or `false` and send the three fields to `POST /api/v1/operator/providers` with your session, `X-Crawl-Session` and `X-Crawl-Provider`. Without `secret` the key stays.
3. Check the new price. Earlier approvals no longer apply. After a change to OpenRouter, repeat the connection test for agents.

## Import accounts from a file

With the source at hand you can store several accounts without the browser. The command never prints a key.

```sh
corepack pnpm providers:import --daily-eur 10 --monthly-eur 50 --areas all < .env
```

It recognizes `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` and `PERPLEXITY_API_KEY`.

| Option                         | Meaning                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `--daily-eur`, `--monthly-eur` | Required. DataForSEO receives both limits, every AI provider the monthly limit.                                          |
| `--areas`                      | Required for DataForSEO, `all` or a list of `keywords,domains,links,ai-search`                                           |
| `--eur-per-usd`                | Exchange rate, otherwise 0.92                                                                                            |
| `--replace`                    | Overwrites accounts that are already set up                                                                              |
| `--production`                 | Writes to an installation instead of the local development database. Needs `CF_DB_HOST`, `CF_EPOCH` and `CF_SECRET_DIR`. |

## Keyword suggestions

Suggestions are off by default. Once a source is connected, they appear while you type in keyword research, and a research run asks the source for more variants. The server sends the phrase, country and language, never a person or website. The browser never contacts the source.

- **Directly from Google** needs no account. The source may refuse requests or change its format.
- **Through your own gateway** also supports suggestions for videos, shopping, news and images. The gateway accepts `query`, `locale`, `country` and `vertical` as JSON at `/v1/suggest` with a bearer token.

Set the source up under **Settings** → **Operator** → **Providers** or on the installation host.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
node dist/cf.mjs autocomplete --home DIR --disable
```

`services.suggestions` must report `healthy`. Switch an existing gateway off before you select direct suggestions. Answers are reused for seven days. While typing, each person can trigger 30 new lookups per minute. After an error, wait 20 seconds.

## Choose sources with a private file

Google sign-in and some optional sources are set with a private JSON file on the installation host. Keep it outside the repository and the web directory and readable only by you.

```json
{
  "external": true,
  "google": { "clientId": "…", "clientSecret": "…", "testing": false },
  "autocomplete": { "direct": "google-web" }
}
```

```sh
node dist/cf.mjs providers --home DIR < PRIVATE_FILE
node dist/cf.mjs providers --home DIR --disable
```

Each call replaces the whole selection, so always include every source you want to keep. `--disable` removes all of them. An update keeps the selection. A restored installation starts without it.

| Field            | Effect                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `external`       | Allows connections to Umami, Matomo, Plausible, Cloudflare and the providers above. Connect each one in its website.                                                                           |
| `google`         | Search Console and Google Analytics 4, needs `external`. `testing` describes the state of your Google project. [How to set it up](installation.md#google-search-console-and-google-analytics). |
| `autocomplete`   | `{"direct":"google-web"}` or a gateway with `address` and `token`                                                                                                                              |
| `marketSupplier` | [Market account in a file](market-supplier.md), needs `external`                                                                                                                               |
| `marketLibrary`  | [Licensed market data](market-library.md)                                                                                                                                                      |

An account saved under **Settings** → **Operator** → **Providers** takes precedence over a file. Never pass keys as command arguments.
