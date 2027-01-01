# Spending per member

The balance belongs to the organization. Each member has a permission for how much of it they may spend per calendar month.

In the Cloud, the balance pays for keyword figures, search results, rankings, keyword research, domain data, backlinks and local checks. You see the maximum price before you confirm. You pay for what was delivered, never more than that maximum. The rest returns to the balance.

Check the price and maximum before confirming. The purchase button becomes available shortly after the price appears. A double click on **Next** or pressing Enter twice in quick succession cannot confirm the purchase.

Enter a budget as `1000` or `1000.50`. Leave out thousands separators. Both a comma and a period work as the decimal separator.

Gift credit is used before purchased credit. If a receipt is missing, check the existing order before buying again. For AI visibility answers without a receipt, the amount stays reserved for up to 24 hours.

Where enabled, you can pay for agent runs and [website chat](chat.md#pay-from-your-cloud-balance) from the Cloud balance. Text generation is not included. For [AI visibility](visibility.md), check the sources and prices shown for the website.

The spending report lists every purchase under its website as soon as the amount is reserved. It counts as running until it is charged. Only charged amounts are part of the sums.

| Permission               | Effect                                                               |
| ------------------------ | -------------------------------------------------------------------- |
| No spending              | The member uses everything that is free. Purchases are refused.      |
| Up to a monthly amount   | Purchases and open reservations count until the amount is used up.   |
| Without a personal limit | Only the limits of the organization, client and website still apply. |

- New members start with no spending. Set another permission in the invitation or later in the team.
- **Team** shows what each member has spent this month. Select the name to change the permission.
- To get more, choose **Request more** there under **My access**. Owners and admins answer in the team under **Requests** and may change the amount.
- Owners are never limited. Admins decide about members and never allow more than they may spend themselves. Only the owner decides about admins.
- People who were members before the update keep spending without a personal limit.
- Schedules and agents spend on behalf of the person who created them or gave the order. They pause when that permission is not enough.
- The month follows the time zone of the organization's monthly limit. Spending is counted from the update onwards.
- Older read keys cannot purchase. [Connected programs](mcp.md#budget-and-purchases) buy only within a budget or after a person has approved the purchase.

If your personal spending permission is insufficient, you get `spending_limit`. The purchase window shows who can approve an increase. Ask there and check **Notifications** for the answer. If the organization, client or website sets a tighter limit, the window names it. The organization’s activity records who made each change and when.

## Prices in euros

Crawl Foundry shows prices, maximums and costs in euros in every language. There is no currency setting.

With your own provider account, the provider bills you in US dollars. Hover over a dotted amount, tap it or focus it with Tab to see the original amount. The price preview also shows the base fee, unit price and rate when available.

The order’s saved euro amount takes priority, followed by its saved rate and then the rate set during [provider setup](providers.md). Maximums round up to the next cent. Expenses round to the nearest cent, with half cents rounded up. Smaller positive amounts read “less than €0.01”. These display rules leave your approval and charges unchanged.

Spending and local click price exports show euros next to the original USD amounts. Without a rate or a saved euro amount, you see USD and the euro column stays empty.

## Top up during a purchase

If **Top up balance** appears in the purchase window, open it and check the amount and invoice details. Pay in the new tab. Return to the original tab to check the result. Review the price again and confirm the purchase separately. Topping up does not raise a spending limit.

## Monthly budgets for clients and websites

On **Balance**, open **By current client assignment** to see spending over the last 30 days grouped by each website’s current client. The [monthly statement](billing-report.md) uses the client recorded with the order. If the order has no recorded client, the current assignment matters. Export the statement before reassigning the website.

You can save a markup for each client. Enter **0** for an explicit zero markup. Clear the field and choose **Keep markup** to remove the saved value.

1. Open a client under **Clients** and choose the **Budget** tile. It shows what is used, reserved and still free this month.
2. Choose an amount or enter your own. Change the whole client and each of its websites directly in their row. An empty field lifts the budget.
3. As an owner or admin, enter a **Ceiling** beside it if the client's managers should only go up to that amount.

The budget of a single website is also in its settings under **Monthly budget**. Once a budget is used up, purchases and schedules pause until the start of the month. Everything free keeps running. Skipped runs are not caught up.

### When a budget is not enough for a purchase

The purchase window shows how much is missing and suggests a new amount that fits. **Raise** only changes the budget. You confirm the purchase afterwards with a click of its own. If you may not raise the budget, the window says who may. For purchases with several entries you can also take only the first ones that still fit, for example with **Only 105**. You then see the new price before you buy.

### What counts and who can change it

You can see this month’s usage even without a budget. It includes open reservations. If an earlier charge cannot be assigned to a client, the amount is shown as unknown. Single AI answers and Prompt Explorer reserve the maximum for your own provider account without debiting your balance. The receipt replaces the reservation with the actual cost. A missing receipt keeps the reservation open.

Without a ceiling, the responsible manager may raise or remove a budget set by an admin. With a ceiling, they can raise it only up to that amount. Only people who can see the member list can see the managers’ names. Raising a budget leaves the purchase pending. Review the new preview before buying.

Owners and admins can set budgets and ceilings. If you manage all clients or a specific client, you can change that client's budget. To change a website budget you need both management access and explicit permission for that site. A budget grants neither spending rights nor access to someone else's finances.

As an owner or admin, open the person's menu under **Team** and select **Website budgets**. Choose a website and select **Allow changes** or **Revoke permission**. With permission, you can edit the **Monthly budget** in the website settings up to the ceiling.

When you delete your account, your permission to manage website budgets ends. Existing ceilings and permissions you granted to others stay in place without your name.

A new budget includes charges already made this month and open reservations. Direct supplier purchases and Connect purchases count too. The organization’s time zone determines the start of the month. Open reservations carry over. Set zero to stop paid purchases. Lifting a budget leaves all other limits in place. The sum of individual budgets can exceed the organization’s monthly limit.

Lowering a ceiling also lowers any higher budget. Wait for settlement before going below open reservations. The tightest limit applies to every purchase, including schedules and programs. A blocked run is skipped. Website budgets and permissions stay out of transfers to another organization.

The purchase preview names the tightest limit and whether you can raise it. This includes purchases of local search volume. If no budget applies, the preview shows no limit. Only people with billing access see the organization's remaining amount.

In MCP, use `team_spending` with `view: limits` to read budgets for fully accessible clients. Use `view: spending` with `group: customer` to group spending by each accessible website’s current client. The equivalent [REST paths](mcp-team.md) under the organization are `GET /limits` and `GET /spending?group=customer`.
