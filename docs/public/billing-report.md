# Limits and client billing

With billing access, select the wallet in the header or open **Team and balance → Balance** from your account menu. The header shows the available amount in euros or your supplier’s balance converted to euros at the rate set for that account. The tooltip names the amount in USD. A narrow screen can hide the amount. It also stays blank if hidden in your profile or unknown. A blank amount does not mean zero.

**Balance** shows spending, limits and each client’s share. The statement sends no invoice and takes no payment. [Member spending limits](spending.md) apply separately.

## Limit spending

All applicable limits apply together. A purchase that exceeds one of them is refused and names it. Free checks always remain possible.

| Limit             | How it counts                                                                          | Who changes it                                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per day           | All websites together, from 00:00 to 24:00 UTC. A warning appears at 80%.              | The owner with **Set daily limit** under **Limits**. It must cover today’s spending and reservations.                                                     |
| Per month         | All paid purchases in the calendar month. The default is 50 EUR and the time zone UTC. | Owners and admins choose **Change monthly limit** under **Limits**. They can also raise it during a purchase. A lower value stops only further purchases. |
| Provider accounts | The [limits of the operator](providers.md#limits) for the whole installation           | The operator                                                                                                                                              |

Open reservations count from the moment of approval, afterwards the amount on the receipt. If a receipt is missing, the reserved amount keeps counting. Scheduled rankings also have a maximum of their own per run and per month. Every change is listed under **Activity**.

[Client and website budgets](spending.md) also apply. When you reassign a website, the spending overview groups even earlier purchases under its current client. Open reservations settle against the original client's budget.

Client and website budgets use the Connect receipt date even if the local result arrived in the previous month. Open reservations still count. This change leaves existing billing reports unchanged.

## Bill a month to a client

1. Choose the client when you add a website, or assign one later in the dashboard with **Assign client**. Assign the client before the first purchase so the order can record the right client.
2. Open **Client billing** and choose client and month. Enter a markup if you need one. **Keep markup** also applies it to this client in future months. Overriding it for one statement leaves the default unchanged. Clients never see the markup.
3. Select **Review month**. You see the costs by day, service and price version. The current month contains what has been settled so far.
4. Select **Export statement as CSV**. If amounts have changed in the meantime, you see them first.

The statement lists recorded website charges, including audits, keyword and market data, local rankings, local search volume and AI requests. A domain check without a website belongs to the organization. It stays out of the client statement. If an AI request lacks a client, the current assignment applies. Export the month before moving the website.

Only purchases with a settled amount count, on the day of settlement in UTC. For purchases with your own provider account the amount and exchange rate on the provider's receipt apply. Purchases through Crawl Foundry count with the cents taken from the balance there. What the provider charged for without delivering usable data is listed as **Not delivered, paid by the organization**. It counts towards your limits, but never towards the client's total or the markup. An open receipt appears without an amount.

The markup is applied to the exact monthly sum, which is then rounded up once to a full cent. The file contains no websites, search terms or credentials. Owners and administrators see all clients. Members need the right to see billing and access to the whole client.
