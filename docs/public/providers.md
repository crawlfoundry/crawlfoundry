# Connect data providers

Rankings, market data and AI answers come from external providers. The operator of the installation connects them once under **Settings** → **Operator** → **Providers**. The accounts then apply to every organization and website. You can also buy SEO data [from your balance at Crawl Foundry](connect.md) instead. With your own accounts you pay the providers directly. Crawl Foundry adds no charge, but every purchase shows its maximum before you approve it.

## Add an account

1. Open **Settings** → **Operator** → **Providers** and select **Set up** next to the provider. The window leads you through small pages with three instructions at most and a picture of the place at the provider.
2. The button on the first page opens the exact page of the provider where you create the key or find your access details. Paste it afterwards. Crawl Foundry checks it right away and for free. If something is wrong, the reason appears at the field.
3. Choose what belongs to the provider: the models and your monthly limit for AI answers, the limits for SEO data, and the areas for DataForSEO. **Switch on** makes the account usable. Until then nobody buys anything with it.

You can stop at any time. What has been checked stays stored, and next time the window opens at the first open step. **View** later shows what applies and when it was checked. There you change each step by itself, check again, switch off or remove the access. The previous value applies until the new one is checked.

Google, Bing, GitHub and email delivery have the same windows. For Google and Bing, Crawl Foundry checks at once that the client ID and secret match. Then you sign in once yourself. This trial proves the access, and only then the window says that it is open to all websites.

For [website chat](chat.md#enable-chat), the operator can connect a local model or use OpenRouter. The organization chooses the models and sets spending limits. Chat is off by default.

### Check setup progress

The setup overview uses saved results. Opening it makes no provider request and costs nothing. If a provider does not disclose your balance for free, that step is skipped once the key works. A key limit alone says nothing about your account balance. SEO data needs a positive daily and monthly limit. AI answers need a positive monthly limit and at least one selected model with a usable price. Chrome loading times only need a working key.

You can always save limits and other details without a new key, even while the provider does not respond. Crawl Foundry does not accept a new key if the provider refuses it, has blocked the account or cannot be reached. Your current access then stays in place, also when you import a replacement with `--replace`. The reason appears below the key field. If only the credit is used up or the key has reached its limit, the key is saved. The window shows where to settle that. Select **Check again** afterwards. Agents use the account only from then on. An initial import still needs a free check. For GitHub, one click creates the app and its key. Which projects the app sees is then decided by each website. File settings remain read-only. No webhook is required.

### Check outgoing mail

Only the installation operator can check or save a mail server. The check verifies the address, secure connection, sign-in and sender in up to ten seconds. It sends no message. The window checks every step as soon as it is filled in and names the field that is wrong. Saving checks again and keeps the previous settings if the check fails. Enter the password again when changing the server, port, connection security or username.

You can make twelve checks per minute per server process, including saves. A separate test message goes only to your own sign-in address. You can request up to three messages per minute. A pending request is reused. After changing the settings, send another test message to confirm delivery.

### Models for AI visibility

Saving a key also updates the model list for free. Crawl Foundry refreshes it every seven days. The operator can request an update once a minute. If the provider fails, the last successful list stays available with the reason for the failure. Crawl Foundry tries again in an hour.

If OpenRouter is unreachable, you can still save a valid OpenAI, Anthropic or Gemini key. Existing or fallback prices apply. If neither is available, you can save the model and order answers once the next price check succeeds.

OpenRouter publishes model names and prices without requiring a key. Crawl Foundry checks up to five models per maker, including the two latest releases of each series where possible. The list excludes special variants, retiring models and models dedicated to images, audio or code. With Exa, only its search fee applies. Sonar uses its own search. For a direct account, the model must also be available to your key and match the maker’s price unambiguously. Perplexity uses the known Sonar route through OpenRouter. Its list needs no request. The recommended model is the newest suitable model in the preferred series. After two successful updates without a saved model, Crawl Foundry marks it as missing and suggests a replacement when available. Your selection stays unchanged.

On the page **Choose models** you tick up to eight models. The one under **Standard** applies to new prompts and the Prompt Explorer. The recommendation is already selected and comes first. Search by model or maker and sort by name or price. If a selected model has been replaced, the page offers its successor with the price. **Details** holds the dollar rate and the date of the list. Click the date to fetch it again.

The typical price in euros is an estimate for one answer with one search. For direct accounts it assumes 1,000 input and 500 output tokens. For OpenRouter it uses the estimate for that route. Point at the price to see the maximum reserved against your monthly limit for one answer. It warns you if even one answer would exceed that limit. The maximum in your purchase preview remains binding. Neither amount includes the fees OpenRouter charges for adding credits.

| Provider                                     | Used for                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| DataForSEO                                   | Keyword data, search results, rankings, domain analysis, backlinks, Google AI Overview and AI Mode |
| SE Ranking                                   | Second source for keyword metrics, keyword ideas, domain data and backlinks                        |
| Autocomplete                                 | Keyword suggestions                                                                                |
| OpenAI, Google Gemini, Anthropic, Perplexity | AI visibility                                                                                      |
| OpenRouter                                   | AI visibility and agents                                                                           |
| Chrome UX Report                             | Real loading times of Chrome users, free                                                           |
| Bing Webmaster Tools                         | Search, index and links at Bing, free                                                              |

Changes apply immediately, to scheduled checks within 15 seconds. The suggestions switch works without a restart. Keys are stored encrypted and never shown again. The page shows at most their last four characters. Members, organization owners and API keys cannot read or change providers. If you change a login or a gateway address, enter the secret again.

## Connected programs

Programs connected through [MCP](mcp.md) or the [REST API](rest-api.md) can only buy with your own DataForSEO account, and only read what it bought, after you confirm that your contract allows it. The window asks for it while you set up DataForSEO. Tick **Connected programs may read purchased data and buy more** and go on. Later you change it under **Settings** → **Operator** → **Providers** through **View** at **Programs**, without entering the access again. If the box is still empty when you connect a program that may buy, the page says so and opens the same window right there.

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
- **Google Search Console and Analytics:** [Set up Google](installation.md#google-search-console-and-google-analytics) once for all websites. Crawl Foundry checks the ID format and return address, then asks Google to check each new ID and secret pair for free before saving. If Google rejects the pair, cannot confirm it or is unavailable, the previous sign-in stays in place. The first sign-in confirms long-term access. Each Google service is checked when used.
- **Bing Webmaster Tools:** Create an OAuth client there, copy the client ID and secret into the window and sign in once. [This is how](bing.md#for-operators).

[IndexNow](index-now.md) needs no access from the operator. The proof is a file on the website itself.

## Two suppliers of SEO data

You can connect SE Ranking beside DataForSEO. With only one of them there is nothing to choose, and the hint of a value names its supplier and date.

1. Open **Settings** → **Operator** → **Providers**, select **Set up** next to SE Ranking and paste the API key. Crawl Foundry checks it for free.
2. Set your limits per day and month. **Details** holds what 1,000 credits cost in your contract. Select **Switch on**.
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

DataForSEO has a limit per day and per month, every AI provider one per month. The limits cover all websites together. **Switch off** sets them to 0 and so blocks every paid request, while the access stays stored. Before each request Crawl Foundry reserves the maximum, so purchases at the same time cannot exceed the limit together. An unclear answer keeps the amount reserved until you [check it against the invoice](invoice-check.md).

A model used through OpenRouter counts towards the OpenRouter limit, even if its maker is also connected directly. A new login, exchange rate or area changes the prices. Get a new quote afterwards and check your schedules.

## Web search for AI answers

AI answers use web search if the model supports it. [AI visibility](visibility.md) lists the supported models. The page **Providers** has no switch for it, but the API has.

1. Read `GET /api/v1/operator/providers` and keep `kind`, `version` and the complete `settings` of the provider.
2. Set `settings.webSearch` to `true` or `false` and send the three fields to `POST /api/v1/operator/providers` with your session, `X-Crawl-Session` and `X-Crawl-Provider`. Without `secret` the key stays.
3. Check the new price. Earlier approvals no longer apply. Saving a new OpenRouter key also checks access for agents.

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

New standard online installations start with Google Web. Updates, restores, offline installs, Cloud and Connect do not turn it on automatically. Starting the app sends no search terms.

Keyword research requests suggestions when you pause after typing at least three characters. There is no separate confirmation. Starting research also requests variants of your terms. Connected programs can ask for suggestions explicitly. Google receives the phrase, country and language from the server. Crawl Foundry adds no user ID, website domain or organization. Avoid typing private details into the search box.

- **Directly from Google** needs no account. The source may refuse requests or change its format.
- **Through your own gateway** also supports suggestions for videos, shopping, news and images. The gateway accepts `query`, `locale`, `country` and `vertical` as JSON at `/v1/suggest` with a bearer token.

Choose a source under **Settings** → **Operator** → **Providers** or on the installation host. A source saved in the app takes precedence for keyword research. Removing it restores the installation choice. The following commands select Google Web, check service health or remove the installation source.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
node dist/cf.mjs autocomplete --home DIR --disable
```

Switch an existing gateway off before selecting Google Web. To pause all lookups without changing the source, switch off **Search suggestions** under **Settings** → **Operator** → **System**. Through the API, use an operator session with `POST /api/v1/operator/providers/suggestions` and `{"enabled":false}`. Send `{"enabled":true}` to resume. Both the response and `GET` at the same address show whether lookups are allowed (`enabled`) and a source is set up (`configured`). This does not start a missing service.

With direct Google Web suggestions, the suggestions service can run free keyword research without a market data account. Open the saved research and check the number of suggestions in its sources. If an earlier lookup is marked unavailable, start a new search. Existing reports stay unchanged.

Research reuses answers for seven days. While typing, each person can trigger 30 new lookups per minute. If Google blocks requests, new lookups pause for one minute across the installation. Cached answers remain available. No paid source takes over.

## Choose sources with a private file

The Google client saved in the app takes effect without a restart. Self-hosted installations need external services enabled. Cloud can use Google separately when the app has outbound access through the Nginx profile or a linked Umami installation. Access only covers the Google services you select. An existing file remains separate and takes effect again when you remove the saved sign-in. Before changing or removing the client, review the affected accounts and website connections. Each preview checks up to 100 older accounts against the proposed, saved and file IDs. Accounts that cannot be opened or still need checking count as affected. Repeat the preview for larger installations. Each account owner can renew access once for all linked websites. Changing only the secret keeps those links. Saving a new version resets the sign-in check.

You can still configure Google and other optional sources in a private JSON file on the installation host. Keep it outside the repository and the web directory and readable only by you.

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

### Keep an existing Umami history

Add a `linkedUmami` array to the complete private file. Each entry needs the new `workspaceId`, its exact `domain`, the existing Umami website `id`, the API server origin `address`, the tracker origin `scriptOrigin` and a read-only session `token`. Use HTTPS origins without a path. Each workspace and each Umami website can appear only once. You can leave `external` off. This option cannot be combined with Connect.

Check the assignments, then run `node dist/cf.mjs providers --home DIR --confirm < PRIVATE_FILE`. In the website's visitor settings select Umami and **Set up by the operator**. Compare a completed period with the original history. Keep one tracker on the page and check that one visit arrives once. Linking reads the existing data. It does not move scripts, collection routes or events.
