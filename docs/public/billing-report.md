# Limits and client billing

Under **Team and balance** → **Balance** you see what your organization has spent, how much it may spend and what each client accounts for. Nothing here sends an invoice or collects a payment. [What each member may spend](spending.md) is a setting of its own.

## Limit spending

Three limits apply at the same time. A purchase that exceeds one of them is refused and names it. Free checks always remain possible.

| Limit             | How it counts                                                                          | Who changes it                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per day           | All websites together, from 00:00 to 24:00 UTC. A warning appears at 80%.              | The owner with **Set daily limit** under **Usage limits**. It cannot be lower than what is already used today.                                        |
| Per month         | All paid purchases in the calendar month. The default is 50 EUR and the time zone UTC. | Owners and administrators, directly in the purchase dialog of keyword research when the limit is reached. A lower value stops only further purchases. |
| Provider accounts | The [limits of the operator](providers.md#limits) for the whole installation           | The operator                                                                                                                                          |

Open reservations count from the moment of approval, afterwards the amount on the receipt. If a receipt is missing, the reserved amount keeps counting. Scheduled rankings also have a maximum of their own per run and per month. Every change is listed under **Activity**.

## Bill a month to a client

1. Choose the client when you add a website, or assign one later in the dashboard with **Assign client**. Do this before the first purchase, because costs stay with the client who applied at the time.
2. Open **Client billing** and choose client and month. You can add a markup in percent for this view.
3. Select **Review month**. You see the costs by day, service and price version. The current month contains what has been settled so far.
4. Select **Export statement as CSV**. If amounts have changed in the meantime, you see them first.

The statement covers audits, keyword and market data, keyword ideas, local rankings, AI requests, agents, texts about the company and suggested answers to reviews paid from the balance. Checks of a domain without a website belong to the organization and are not included. AI requests of a website do not store the client. They always count for the client who is assigned to the website when you open the statement, so export a month before you reassign a website.

Only purchases with a settled amount count, on the day of settlement in UTC. For purchases with your own provider account the amount and exchange rate on the provider's receipt apply. Purchases through Crawl Foundry count with the cents taken from the balance there. What the provider charged for without delivering usable data is listed as **Not delivered, paid by the organization**. It counts towards your limits, but never towards the client's total or the markup. An open receipt appears without an amount.

The markup is applied to the exact monthly sum, which is then rounded up once to a full cent. The file contains no websites, search terms or credentials. Owners and administrators see all clients. Members need the right to see billing and access to the whole client.
