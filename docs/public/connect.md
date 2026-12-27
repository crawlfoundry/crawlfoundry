# Connect to Crawl Foundry

A self-hosted installation can buy SEO data and answers of AI models from your balance at Crawl Foundry. You then need no account with a data provider. Once connected, it keeps working without an expiry date. Connect is optional, and [your own provider account](providers.md) still works.

Until Crawl Foundry has opened the service, **Settings** → **Operator** → **Providers** shows no **Connect** entry.

## Connect

1. In your installation, open **Settings** → **Operator** → **Providers** → **Connect** and choose **Connect to Crawl Foundry**.
2. The browser opens Crawl Foundry. Sign in, choose the organization that pays and set the most the installation may spend per month. Only an owner of that organization can confirm.
3. You return to your installation. If you have not stored an account of your own for SEO data or AI answers, it uses your balance for them from now on.

The installation always contacts Crawl Foundry itself. It needs outgoing HTTPS, but no public address and no open port.

### Connect while installing

At Crawl Foundry, open the settings of your organization and choose **Connected installations** → **New installation**. You get a complete command with a code. Run it on the new server and the installation is connected afterwards. The code is valid for one hour and works once.

## What a purchase costs

You see the maximum before every purchase. It is reserved in your balance, and you pay only for what was delivered. The price includes the margin of Crawl Foundry on the supplier's price. Without a balance no purchase starts. Existing data stays visible.

The provider still bills you directly for purchases through your own key.

## Limits

| Limit                             | Who sets it                           | What it covers                              |
| --------------------------------- | ------------------------------------- | ------------------------------------------- |
| Monthly and daily limit           | An owner of the paying organization   | Everything this installation buys           |
| Monthly limit of the installation | The operator of the installation      | Can lower the payer's limit, never raise it |
| Limit per organization            | The operator of the installation      | One organization in this installation       |
| [Limit per member](spending.md)   | Owners and admins of the organization | One person                                  |

The tightest limit always applies. An organization without a limit of its own cannot buy until the operator allows it.

## Switch between the balance and your own key

**Settings** → **Operator** → **Providers** shows where SEO data comes from. Use **Change source** to switch at any time without installing again. Purchases under way finish with the source they started with. Then check your schedules for local rankings and confirm the new price.

AI answers have a line and a source of their own:

- **Google** (AI Overviews and AI Mode) follows the source of SEO data.
- **GPT, Claude and Perplexity** follow the source of AI answers. While they come from the balance, your own keys for Anthropic and Perplexity rest.
- **Your own keys for OpenAI and Gemini** are still used directly.

A [run of AI visibility](visibility.md) never costs more than the confirmed maximum, even when it uses both sources. Agents and writing still use your own keys.

## Programs, reports and exports

[Programs connected through the API or MCP](mcp.md) use data from Connect like data of your own account. They see the price, buy within their budget and read what was bought. The budget, the limits of this installation and the limit of the payer apply together.

Crawl Foundry states for each kind of data whether programs, reports, exports and other websites may use it. Your installation fetches this statement every few minutes, so there is nothing to set up. A new permission also covers data you bought before and costs nothing. If a permission ends, programs no longer get this data. People still see it in the app.

## What is transferred

Crawl Foundry receives the address of your installation, the phrases, domains or questions to AI models you look up with country, language and device, and an order number. Names of users, clients and websites are not sent. Crawl Foundry deletes results as soon as your installation has collected them, otherwise after seven days at the latest. The receipt of the purchase is kept.

## When something does not work

| Message                         | What it means and what helps                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crawl Foundry cannot be reached | Existing data stays visible. Open orders continue once the connection is back. Nothing is bought twice.                                                                                |
| Waiting for you                 | The installation was restored from a backup. Confirm that the former one no longer runs.                                                                                               |
| Active twice                    | Two copies of the same installation buy at the same time. Purchases are paused. Stop the copy that should not keep running and choose **Connect again** in the other one.              |
| Paused                          | An owner of the paying organization has paused purchases. They release them under **Connected installations**.                                                                         |
| A program gets `not_shared`     | Crawl Foundry has not allowed this use yet, or your installation has not asked since. Update the installation and open **Settings** → **Operator** → **Providers** → **Connect** once. |
| A purchase is **under review**  | The outcome is still open. The amount stays reserved for at most 24 hours and is then settled by the actual result. Do not order again until then.                                     |

### Why nothing is bought

If your balance or a limit stops purchases, the installation names the reason. Everything about the balance is also shown under **Connected installations**:

- **No balance:** Add funds. After paying at Crawl Foundry, **Back to the installation** takes you back, and purchases work again there within seconds.
- **An amount is due:** An earlier payment was taken back after part of it had been spent. Add funds, the open amount is settled first.
- **Balance locked:** A payment is disputed or under review. Adding funds does not end this. Purchases already sent are still settled.
- **Monthly or daily limit used up:** Raise the limit or wait for the next month or day (UTC).
- **Crawl Foundry is not selling data right now:** Your balance stays untouched and you have nothing to do. A confirmed price stays valid until it expires.

If Crawl Foundry cannot accept a purchase after you confirmed it, the order ends at once, its reservation is released and nothing is charged.

## Leave the former Connect profile

Installations that used the former pairing with a provider profile switch once with `node cf.mjs release-connect --home DIR`. Without `--confirm` the command changes nothing and names what is lost: there is no way back, metrics bought with the former profile are no longer shown and schedules need a new confirmation. Receipts stay. Then repeat it with `--confirm` and connect again under **Settings** → **Operator** → **Providers**.

## Disconnect

Either side can disconnect at any time, in the installation under **Settings** → **Operator** → **Providers** → **Connect** and at Crawl Foundry under **Connected installations**. New purchases end at once, and those under way are still settled. Your balance stays at Crawl Foundry.

If you later connect the same installation to the same organization again, the former connection continues with its receipts.
