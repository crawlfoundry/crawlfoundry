# Providers

[The guide for operators](public/providers.md) covers setup, limits and prices. This page holds the rules behind it.

## Stored credentials

The application seals each password, key and token with the installation key (`connectionKey`, AES-256-GCM) and stores it in `app.provider_setting`. Only `cf_migrate` reads the table. The application and the workers call `app.provider_runtime()`, which returns sealed values. Only processes that hold the key can open them. In Docker the market service receives a derived key (`secrets/providers-key`). It opens the DataForSEO account and the suggestion source of keyword research, never the key of an AI model. The code enforces this in `openProfile`. The derived key itself fits every provider setting, except OpenRouter with the isolated agent key (`CF_AGENT_KEY_MODE=isolated`). Because no worker of a Docker installation answers AI questions in keyword research, the app does not offer them there (`discovery.models` in `createApp`). A stored suggestion source the process cannot open is unavailable. The source from a file applies only while none is stored (`suggestions` in `providerHub`). While the market service is not running, a new research run ends with the data of the installation, its Google suggestions are unavailable and offers and purchases answer `service_stopped`.

No browser, client, log or event receives a secret. The operator view shows at most the last four characters of a secret with 16 or more. Only the installation operator reads, saves, tests or removes a provider. Everybody else gets 403.

A changed login, exchange rate or area starts a new price version. Changing only a limit does not. A database lock admits purchases one after another, so two of them cannot exceed the limit together.

## Consent for programs

The box for connected programs is a row of `billing.supplier_agreement` with `confirmed_by`, `wording` and the uses `api` and `mcp`. No second flag stands beside it. `app.set_program_consent` writes and ends it, only for the operator with an own session and only for `billing.own_account()`, and `billing.guard_supplier_agreement` checks both once more. `billing.agreement_covers` lets it count only while its account is still the one of the installation. A trigger on `app.provider_setting` ends it when the login changes or the provider is removed. While Crawl Foundry supplies the data through Connect it rests, and it counts again when the installation returns to the same account. No answer and no log contains the account.

A withdrawal and a purchase of a program take the lock of that row first (`billing.lock_consent`, `jobs.agent_may_send`), then the lock of the account. So nothing is sent after a withdrawal has been answered. `consent_missing` is the reason of `not_shared` only while an own account pays and no agreement opens both ways.

## End of the result list

An order buys a depth of 10 to 100 positions in steps of ten. Google sometimes shows fewer results. The list counts as checked to the ordered depth only if all of this is true:

- The result is successful and every crawled page is present.
- Fewer pages were crawled than ordered, at least two.
- The last page has at most seven results and fewer than every page before it. Ten results on the last page can also be a list that was delivered short.
- The settled amount is lower than the order amount.

Then a keyword without an own result is **not found** to that depth and the order is complete. The lower amount is booked as the actual cost. Without this proof the delivery stays partial and proves only the positions it lists. An order for 10 positions crawls one page and never proves an early end.

If a result URL cannot be stored safely, only its website is kept and the entry is marked as shortened. If the website itself is unclear, the place is kept as unknown. Later results keep their numbers.

Every ranking order asks for protection against shortened lists (`resolve_poisoned_results`). It costs one more page per keyword. Orders accepted before this change keep their terms.

## Counting shortened lists

The maintenance action `rankings-short-lists` counts stored measurements that may come from shortened lists (21 to 30 results on 16 and 17 December 2026). It only reads, changes nothing and prints numbers per day without names or keywords.

## Adding a DataForSEO product

Describe the endpoint, its prices and its path in [`dataforseo-products.ts`](../packages/core/src/providers/dataforseo-products.ts) and the calculation in [`pricing.ts`](../packages/core/src/pricing.ts). Profile, approval per website, limits and receipts then apply without further changes.
