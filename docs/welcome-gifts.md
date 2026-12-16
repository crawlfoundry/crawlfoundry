# Welcome credit in disposable tests

[Deutsch](de/welcome-gifts.md)

The campaign starts **off**. A maintainer can exercise it through `welcomeGifts` in `@crawlfoundry/database/testing` on a disposable loopback database. There is no customer-facing offer, external purchase, marketing, real payment or activation switch in the application. An ordinary local installation cannot use the test credit. The examples below are test terms only.

## Claim and payment

1. The test operator sets positive lifetime, daily and monthly purchase ceilings in EUR cents. Pausing stops new claims. The ceilings remain fixed and already funded claims keep their terms.
2. The operator checks a verified account and records a team-specific challenge. A fresh review replaces the prior decision, so an operator can reconsider a refusal. A session with current billing permission must confirm that team within 15 minutes. Five attempts per hour apply across teams. The test substitutes a human decision for an external bot check.
3. The first claim commits 1,000 cents for both stages and credits 500 cents. The permanent account ID identifies the beneficiary across teams and channels. A change of email, membership or installation cannot renew that claim on the same central ledger. Unlinked accounts cannot reliably be matched to a person.
4. The first verified test purchase for that account and team with at least 1,000 net cents releases the other 500 cents. Both payment and verification must occur within 30 days of the claim. Each gift lasts 30 days from its own posting. These UTC intervals do not expire purchased funds.

Before a qualifying payment, the person may spend 200 gift cents per Berlin calendar day. The allowance includes reservations made on their behalf. Releases count against the original day. Losing qualification restores the limit for future spending. A dispute freezes the unused second gift. A loss or refund below the threshold reverses only its unused share. A later win can restore that share until the original expiry. The first gift stays separate. Used gifts never create debt.

## Purchase ceiling

The campaign covers one cent of landed cost per promised cent, including fees and currency reserve. Orders above that safe bound are refused. Gross new commitments and gross new reservations each respect day and month ceilings. The lifetime ceiling never resets.

The budget separates outstanding promises, job reservations, risk of a supplier invoice after customer release, unsettled costs and confirmed purchases. A terminal order replaces its risk reserve with the outstanding cost. An internal, uniquely identified final receipt clears a difference. Mixed payments round the gift share up once per order. A test receipt requires an explicit amount, including zero for confirmed no cost. All provider amounts are synthetic.

Run `node --test --test-concurrency 1 tests/db/welcome-gifts.test.ts tests/contracts/welcome-gifts.test.ts` from the repository root. Tests use isolated PostgreSQL clusters and the loopback sample checkout. Public launch would require approved terms, actual identity and abuse controls, verified payment and supplier evidence, and separate authorization.
