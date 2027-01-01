# 0016: One way to pay for data from the balance

Status: Accepted

## Context

The Cloud and Connect sold national keyword figures only. Every sale needed single approvals that ended after 24 hours. Gifts and payments could not be spent from the same account, because one unproven tranche closed the whole book. All other data was limited to installations with their own supplier account.

## Decision

- Each kind of data keeps its own order table, idempotency and worker. Reservation and settlement run through `billing.purchase_reserve` and `billing.purchase_settle`. An order is identified in the book by `(source, source_id)`.
- A channel sells a product only while its switch (`billing.purchase_channel`) is open and a written agreement (`billing.supplier_agreement`) names the product. Without an entry the channel is closed. Both are bound to the installation, so a restored copy sells nothing.
- An agreement lasts as long as the contract. The operator can revoke it at once and is warned 60, 30, 14, 7 and 1 day before it ends. The 24 hour approvals keep working for tests with a single customer.
- Every tranche proves itself: a checked payment, a welcome claim or a credit in the operator's journal. A tranche without proof is not spendable. The rest of the balance stays usable.
- The customer pays the receipt with the markup of the channel (Cloud 50 %, Connect 40 %), rounded up once per order and never more than the confirmed maximum. The operator carries the rest.
- The text about a company (`company_brief_money.sql`, source `brief`) is one model call under the product `agent` of the supplier `openrouter`. In the Cloud it starts only with a click on its price, and the customer pays only for a usable text. An organization gets at most 20 calls without a charge within 24 hours, because the operator pays for them. The row keeps the limits it was held against, so the spending of a person, the month and the report count the same amounts.
- `billing.model_account()` is the account in an agreement for models. It follows the stored key, so a new key needs a new agreement.
- Cloud and Connect share one balance per organization. A Cloud serves both channels, each under its own switch, agreement and supplier account.
- The switch is checked for the offer, the reservation and directly before the first request. After that the order is always settled.
- The last check before a reservation (`billing.guard_purchase_reservation`) reads from the stored order what it buys. Each source has one function `billing.<source>_needs` that names product, supplier and account. Every product needs its own open agreement, and an unknown source or order is refused. Audits run on our own servers, paired sales are checked against their pairing and a self-hosted installation pays its supplier itself. A single approval of the seller still permits keyword orders and agent work in the Cloud. A channel that was closed on purpose stops approved agent work as well, a missing entry does not.
- An AI answer and an exploration need an open agreement with every supplier they ask. The account is chosen later, so one agreement of that supplier is enough. A run over many questions reserves before its suppliers are known and needs any open agreement for AI answers. Each question is checked again right before it is sent. A question whose supplier is closed waits for at most six hours, costs nothing and its money returns when the run ends.

## Consequences

- An unclear answer holds the balance for at most 24 hours. After that the customer gets it back and the possible purchase stays with the operator. A late receipt never charges the customer again.
- An open dispute or an unpaid reversal stops new purchases of the whole organization, not only of the disputed payment.
- The customer never sees our purchase price in the Cloud. Offers carry no supplier lines there.
- The web server runs keyword research questions in the AI lane. Cloud purchases require an open OpenRouter channel and an agreement for the agent product. Connect uses a separately advertised text request with one operation per question. Recovery checks the existing operation before settlement.
