# Daily spending and customer statements

[Deutsch](de/kundenabrechnung.md)

Open **Organization → Balance**. The local demo uses simulated prices and receipts. These controls do not enable a payment provider or send a customer invoice.

The [EUR ledger](adr/0004-eur-ledger.md#english) explains how purchases, gifts, holds and disputes affect the amount available to spend.

## Set a spending limit

As owner, select **Set daily limit** under **Usage limits**. Enter an amount in EUR with up to two decimal places. A limit of zero stops new paid work. The organization can still run free checks.

The limit covers all websites in the organization. Reservations count on the UTC day the job was admitted. Setting a limit partway through the day includes earlier charges and open reservations from that day. You cannot reduce the limit below this amount. At 80% the page shows a warning. A new paid job that would exceed the remaining amount is refused. The next window begins at 00:00 UTC. Changes appear in **Activity**.

Direct keyword orders using an operator's own credentials reserve the estimated supplier cost separately from any wallet. This also applies to [scheduled ranking checks](ranking-schedules.md). The counter uses the reported cost after dispatch, including supplier work that could not be delivered. When a receipt remains uncertain, the reserved estimate counts against the day. The separate supplier risk limit still applies.

## Preview a month

1. Under **Clients**, name a customer and assign a website before ordering work. Open **Balance → Customer billing**.
2. Select the customer and a UTC month. Optionally enter a percentage markup for this preview. It resets when switching customers.
3. Select **Review month**. Inspect the daily breakdown by service, price version and cost basis. The current month includes only work settled so far.
4. Choose **Export statement as CSV**. Access and totals are checked again. If the statement changed, review it and repeat the export.

Owners and administrators can review all named customers. Members need billing permission and access to all customers or the selected customer. A website assignment alone does not grant customer billing access.

The statement uses the original customer and the date of settlement. It includes all audit and keyword captures in the selected month, even beyond the 500 entries available in the usage history. Reservations, releases and failed orders are excluded. Changing a site's assignment does not move earlier costs. Website names, searches, credentials and supplier receipts stay out of the CSV.

For wallet orders the basis is the actual charge. A direct keyword purchase without prepaid credit uses the recorded supplier amount and exchange rate for complete deliveries. Incomplete direct purchases appear without a charge because their full cost cannot be attributed safely. The simulation applies the markup to the unrounded monthly sum and rounds up once to a whole EUR cent. CSV detail costs are in EUR. The final row contains the markup and the total in EUR cents.
