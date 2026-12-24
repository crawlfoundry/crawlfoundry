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
- Editing is needed to buy, managing to delete for good. An own running check may be stopped by its buyer.
- Adopting copies the link lists into a website of the same organization. Nothing is bought again.

## Where it lives

| Part                           | File                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Contract                       | `packages/contracts/src/domain-checks.ts`, `domain-check-result.ts`                                         |
| Price and next request         | `packages/core/src/domain-check-plan.ts`, `ai-check-plan.ts`                                                |
| Service and worker             | `packages/core/src/domain-checks.ts`, `domain-check-runner.ts`                                              |
| Supplier account and simulator | `packages/core/src/providers/check-account.ts`, `check-simulator.ts`                                        |
| Storage and purchase           | `packages/database/migrations/domain_checks.sql`, `domain_checks_purchase.sql`, `domain_checks_records.sql` |
| Pages                          | `apps/web/src/domain-check.tsx`, `checks-*.ts(x)`                                                           |

Buying through Connect is not offered yet, the tools then say that the purchase is unavailable.
