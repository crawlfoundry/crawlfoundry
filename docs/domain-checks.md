# Checks of any domain

The tools under "Werkzeuge" check any domain, brand or question without creating a website first: backlinks, AI answers, brand and a single prompt. A check belongs to the organization that pays for it and has a fixed address, `/o/<organization>/checks/<number>`.

## Path of a check

1. `POST …/checks/terms` answers who pays, whether the person may buy and what each part costs.
2. `POST …/checks/quote` freezes one price for five minutes. It contains only what is missing: a current check of the same subject opens for free, and link lists of an own website are taken over when the person may open that website. The answer names the day and the amount, never the website.
3. `POST …/checks/buy` accepts exactly this price. One order (`jobs.check_order`) reserves it once.
4. The worker (`domain-check-runner.ts`) fetches page after page. Each request is recorded as `jobs.check_call` before it is sent, stored once in `data.domain_check_page` and never bought again when its answer is lost.
5. The order is settled once. The organization pays for stored answers, at most the accepted price. Rejected and lost requests are at the cost of the operator.

## Rules

- Before every request the delivered, the unclear and the next page together have to fit into the accepted price.
- An own supplier account has one daily and one monthly limit. Checks and requests of websites count against it together, open orders in full.
- Each kind of check is sold under exactly one product of the supplier agreement: links under `marketLinks`, AI tools under `visibility`. `billing.purchase_lock` asks for this product before the reservation and again before every request. The booking itself asks once more and reads the product from the order (`billing.market_needs`, `billing.visibility_needs`).
- The spending report lists every order of a check. A free check has no website there.
- The bookings of the balance name every source of the book once (`billing.booking_job`). A new source adds its table there, otherwise its bookings stay without a website.
- The statement for a customer takes every charge of the balance from the book through the same function. It contains only checks inside a website of that customer. Free checks belong to the organization.
- The activity shows person, amount and end of a check. Its domain is only there for whoever may open the check, and it leaves when the check is deleted.
- Pages are stored in order. A gap can never look like a complete list. Every list says whether it is complete or an excerpt.
- Lost links are a part of their own. Without it the result says "not checked", never 0.
- A current result is reused for 7 days (links, live answers) or 30 days (stored answers, mood on the web).
- Raw pages leave after 183 days, their figures after 36 months.

- An open order counts as pending for the operator: a handoff, a new provider and the retirement of an installation wait for it. The recovery proof, the replay of a backup and `check-invoice` include every order and request.

## Access

- Members with access to every website see all checks of the organization, others see their own. A question asked inside a website follows the access to that website. Customers and agents see none.
- Editing is needed to buy, managing to delete. A link check goes into the trash for 30 days, checks of AI answers, brand and prompts are deleted for good. An own running check may be stopped by its buyer.
- Adopting copies the link lists into a website of the same organization. Nothing is bought again.
- A program sees the checks of its websites and those of the organization with its customer (`data.domain_check.customer_id`). Whoever starts a check may name the customer, the price offer keeps it and only a customer with a website this person sees is accepted. Adopting sets the customer once for a check without one, `market_opening.sql` did it for everything adopted before. A check without a customer stays invisible to every program.
- A program prices a check with `backlinks.preview_domain_check` for the customer of its website (`packages/core/src/purchases/checks.ts`). The order follows the budget of the connection and the agreement with the supplier for its way, both are checked again right before the supplier is asked. A person who approves buys with their own access.
- An agreement for programs names a website (`supplier_contract_use`). Bought rows of a check without one therefore reach a program only after it was adopted. Until then the answer says `not_shared`.

## Taking a check over

- Every copied page gets a receipt in `jobs.check_adoption`, written in the same transaction before the document. It names the order that paid for the page and holds no amount. The guard of the document refuses a page without it.
- `billing.market_permitted` reads that receipt as a second proof: same organization, same customer, this website, a settled order with a stored answer, and an agreement for the account that bought it. The rules before it are the same as for every other purchase.
- A page the check took from a website is proven by the purchase of that website. Its agreement also has to allow the use on another website. The order is found by the identical content, because the check never names the website.
- `jobs.reusable_market` accepts the receipt like an order. The list is then free on the website for as long as a bought one would be.
- The amount stays with the check. The website shows none, otherwise it would count twice.
- The answer names what stayed behind: `erased` by a person on the website, `expired` rows, `unproven` without a receipt, and `lost` links, which belong to the check. The dialog shows it before the website opens.
- All pages with the same check and module are one list, even when they come from different days. `data.domain_lists` decides which pages belong together, which list is the newest and whether one is whole. Reading, the merged lists of the profile, retention, deleting a state and the export release all count such lists.
- The website reads the first 10 pages of a list, 10,000 rows. Beyond that its search, filters and order say that they cover an excerpt, and a loss is never concluded. An export asks for the saved pages one by one and contains all of them. It is released only when every document behind its rows is.
- Deleting a state deletes everything one check brought along, on its newest day.
- Lists taken over before receipts existed get theirs once with the update (`domain_adoption_receipts.sql`). The fingerprint of the copy names its check, page and website. A receipt is written only when exactly one order can have paid for the page. A deleted check, two possible orders, or a website that changed its customer or organization since leave the copy as it was. Taking the check over again proves such a copy without buying or copying it a second time, as long as the check exists.
- Only `cf_migrate` reads the table. The application and the worker use the functions.

| Event                                           | Receipt                                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The check is deleted                            | Stays. The order it names stays too.                                                                                |
| The document is erased on the website           | Leaves with it, and the page does not come back.                                                                    |
| The website gets another customer               | Stays with the old customer and opens nothing, like an order. Taking the check over again opens it for the new one. |
| The website should move to another organization | Refused while it holds documents. The receipt names the organization, so it would open nothing there.               |
| The website or organization is deleted          | Leaves with the documents. The order stays as the receipt of the purchase.                                          |

## Where it lives

| Part                           | File                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Contract                       | `packages/contracts/src/domain-checks.ts`, `domain-check-result.ts`                                         |
| Price and next request         | `packages/core/src/domain-check-plan.ts`, `ai-check-plan.ts`                                                |
| Service and worker             | `packages/core/src/domain-checks.ts`, `domain-check-runner.ts`                                              |
| Supplier account and simulator | `packages/core/src/providers/check-account.ts`, `check-simulator.ts`                                        |
| Storage and purchase           | `packages/database/migrations/domain_checks.sql`, `domain_checks_purchase.sql`, `domain_checks_records.sql` |
| Taking over                    | `packages/database/migrations/domain_adoptions.sql`, `domain_deliveries.sql`                                |
| Pages                          | `apps/web/src/domain-check.tsx`, `checks-*.ts(x)`                                                           |

Buying through Connect is not offered yet, the tools then say that the purchase is unavailable.
