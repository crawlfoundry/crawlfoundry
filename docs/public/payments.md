# Top up the balance

**You can try the software without a payment account.** Keep real payments off during the Docker preview. Version 0.0.3 asks Polar to issue a refund at most once per approval. If you enabled payments in 0.0.2, compare each pending refund with the records in Polar. A lost response could make 0.0.2 repeat a partial refund without another approval.

Organizations can buy balance themselves once the operator has switched on a payment provider. Without a provider nothing changes: there is no button to top up and no contact with Polar or Stripe.

## Which balance can I use today?

Under **Team and balance → Balance**, compare the remaining credit with the amount available today for each source. For example, with €5 purchased and €5 of starting credit, you have €10 in total. If you have not spent any credit or reserved it for jobs, €7 is available today. This includes €5 purchased and €2 of starting credit.

For the second €5 bonus, add at least €10 in net credit in **one payment** by the date shown. Two €5 payments do not qualify. The top-up form shows how much to increase your selection before paying.

## Buy balance

1. Open **Team and balance** → **Balance** and choose **Top up balance**. Owners, admins and members with access to billing can do this.
2. When Polar sells the credit, you can buy it for yourself or a business. Choose €5, €10, €20, €50, €100 or €200 or enter a whole euro amount from €5 to €200. Personal purchases need no company details. Other payment methods offer €10, €20, €50, €100 and €200 for businesses.
3. The amount you select is your net credit. Polar shows the tax and total before you make the one-time payment. For example, at 19% tax, €5 of credit costs €5.95. Pay on the provider’s page.
4. When you return, a window shows whether your balance has been credited. From there you go back to the page you came from, top up more or open the invoice. The app checks pending payments daily. If the credit is still missing, contact the operator and do not pay again.

If you started a top-up while choosing data, return to the original tab and select **Done** once the payment appears. Your selection stays in place and the available balance updates. If the price check fails, you can retry it for free. This does not place an order.

Only the person who started the top-up can check its individual confirmation. The amount paid includes tax. The credit and any bonus appear separately. For new top-ups, the total and immediately available balances refer to the moment the credit was posted. The daily limit on starting credit, reservations and outstanding debt can affect what you can spend. A later bonus, refund or chargeback leaves those historical figures unchanged. Older top-ups may lack both balances.

Returning from the payment page or waiting a long time does not tell you whether money was taken. If the result is unclear, check with the provider before trying again. Returning to the original page never places an order. With Connect, the way back is available only while the link is valid.

Every payment is listed under **Top-ups**. If Polar is the seller, you also find its invoice there.

## Invoice details and invoices

If the operator sells the balance, the first top-up asks for the invoice details of your company in the same window: company name, address and country, and if you like a VAT number, an email address for invoices and an order number or cost center. If something is missing or your country is not possible, the window names the reason. The total with tax appears once the details are complete.

The **Invoices** tab under **Team and balance** lists all invoices. It appears once this installation sells balance itself or you have received an invoice. Select an invoice to see it, view it large or download it as a PDF. The PDF also contains the invoice as data (ZUGFeRD), so accounting software can read it.

- The invoice is sent by email as an attachment after the payment, to the address from the invoice details or otherwise to the person who bought. You can send it again.
- You change the details in the tab. If the name or address on an invoice is wrong, choose to issue the invoice again. The amounts stay the same. If the tax would change, you need a refund and a new purchase.
- A refund or a charged-back payment adds a correction that names the original invoice.

## Refunds

You can request a refund of unused purchased balance in the list. The amount is on hold until the operator decides. After approval the money returns the way you paid.

If a refund fails after it was booked, the amount returns to your balance. If the same payment reaches €10 net again, you also get the unused bonus back with its original expiry date.

If someone disputes a payment at the bank, the organization cannot spend anything until the bank has decided.

## For operators

Under **Admin** → **Payments** you set up Polar and Stripe, each separately for test and live. Keys are stored encrypted and never shown again.

|                         | Polar                        | Stripe                          |
| ----------------------- | ---------------------------- | ------------------------------- |
| Seller                  | Polar                        | you                             |
| Tax                     | set by Polar                 | from your details as the seller |
| Invoice to the customer | written by Polar             | written by this installation    |
| Needed to switch it on  | a key and a one-time product | a key and your seller details   |

If message setup fails, the product stays saved. An account already taking payments can keep selling if only message permissions are missing. Grant the missing permission and repeat setup.

**Set up** opens a window that leads you through small pages with three instructions at most and a picture of the place at the provider.

1. For Stripe you first enter who sells. Then open the page for the key, set the permissions it names and paste the key. Crawl Foundry checks it right away and names missing permissions at the field.
2. **Create now** sets up the rest in your account: the product at Polar and, with a public HTTPS address, the payment messages. If one part fails, the other stays saved. Fix the permission or wait for the provider to respond. The next attempt first checks what already exists.
3. For live payments you note who clarified the tax. **Switch on** opens top-ups.

You can stop at any time, and next time the window opens at the first open step. **View** later shows what applies and when it was checked. There you change each step by itself, check again, switch off or remove the access.

The free check only reads from the provider. It identifies missing read permissions. Write permissions can only be confirmed during use. If the provider refuses a purchase because of the key or a missing permission, the account shows **Check failed**. Then check the write permissions and whether your account at the provider may accept payments. Switching on checks access again, including your seller details for Stripe and tax clearance for live payments. A new key keeps an active account on. A failed replacement leaves the previous key in place. The key of another organization or another account is refused. Remove the access first if you really want to move.

After removing the access, a new key for the same organization or account reopens the existing record. Its history, open purchases, refunds and disputes stay together. Switch the account on again when ready. The key step can be complete while write access is still unconfirmed. The first successful checkout or refund with this key clears that note.

### Polar

Create an organization key in [Polar](https://polar.sh/dashboard) or its [test environment](https://sandbox.polar.sh/dashboard). Full automatic setup uses eleven permissions.

- Keep the eight existing permissions for checking and selling. These are `organizations:read`, `products:read`, `checkouts:read`, `checkouts:write`, `orders:read`, `refunds:read`, `refunds:write` and `disputes:read`.
- Add `products:write` to create a product and `webhooks:read` and `webhooks:write` to set up messages. Without a public HTTPS address, omit the last two.

If no product is saved or the saved product was archived or deleted, setup looks for the one-time product marked for this account. If needed, it creates **Credit** (**Guthaben** in German) with a €10 catalog price. If your Polar organization uses another default currency, setup adds a fixed price in that currency too. For each purchase through Crawl Foundry, the app sends only the selected amount in euros.

**With a product of your own** the original eight permissions are enough. Send its ID as `product` to `POST /api/v1/operator/payments/account`, as the window does not ask for it.

With the source at hand you can also pipe in existing Polar credentials, so that they never appear on the screen or in the command history. The input holds `POLAR_ACCESS_TOKEN` and, if you have one, `POLAR_WEBHOOK_SECRET` as `KEY=VALUE` lines:

```sh
corepack pnpm payments:import < polar.env
```

Without `--production` this writes to the local development database. With it the command needs `CF_DB_HOST`, `CF_EPOCH` and `CF_SECRET_DIR`. Add `--sandbox` for a test token and `--replace` to exchange stored credentials. The command only reads from Polar, stores the credentials encrypted and leaves a new account switched off. Replacing a key keeps an active account on. It names missing permissions. Then switch Polar on under **Payments** and delete the file.

### Stripe

Use a [secret key from Stripe](https://dashboard.stripe.com/apikeys). A test key only fits test. A restricted key must be able to write checkout sessions and refunds, and to read payments, charges, disputes, balances and its own account. For automatic messages, grant write access to webhook endpoints (`webhook_endpoints:write`), which includes reading them. Omit it with a destination of your own or without a public HTTPS address. Stripe needs no separate product.

### Seller details

For your own sales through Stripe or bank transfer, enter who sells under **Payments** → **Seller**: name with legal form, address, email for questions, tax number or VAT number, taxation, tax rate and the prefix of the invoice number. Nothing about the taxation is preselected. Clarify it with your tax adviser. Without these details neither Stripe nor a bank transfer can be used, not even for a test, and the window says so.

- Every change is a new version. Invoices already written keep the details they were written with.
- If you take back **Allow own sales**, Stripe is switched off. Turning it on again does not switch Stripe on by itself.
- Without a VAT number, or as a small business, you only sell to companies in Germany. Companies in other EU countries need a confirmed VAT number. Outside the EU only Polar sells.
- Set up the mail server so that customers receive their invoices by email. Without one they only find them in the app.
- Invoices are kept until the end of the eighth year after they were issued and then deleted. If a tax audit is running, pause the deletion in the same window.

### Messages from the provider

Messages let you book payments even if the customer closes the window. Without a public HTTPS address, setup skips messages. The app also books payments on return and checks them daily.

If Crawl Foundry already has a signing secret, setup leaves the destination and secret alone. If Polar later disables that destination, switch it back on in Polar.

**A destination of your own** is created at the provider with the events below. Its address is `hookPrefix` followed by the `hook` of the account, both from `GET /api/v1/operator/payments`. Send its secret as `hookSecret` to `POST /api/v1/operator/payments/account`. Changing the secret clears the earlier confirmation. After a restore, paste the key again and repeat setup.

| Provider | Events                                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Polar    | `checkout.updated`, `checkout.expired`, `order.paid`, `order.updated`, `order.refunded`, `refund.created`, `refund.updated`, `dispute.created`, `dispute.updated`                        |
| Stripe   | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, all `refund.*` and all `charge.dispute.*` |

### Test and live

A test purchase runs through everything, but adds no usable balance. Live can only be switched on once you have noted who clarified the tax treatment of the balance, and when. If you remove the note, no new purchases start. Payments that have already begun are still booked.

### Bank transfers and cases to check

- Book a verified transfer with **Book a bank transfer**. This needs your seller details and the invoice details of the organization. The same bank reference never books twice. You do not have to be a member of the organization.
- Decide on refunds in the operator **Overview**. The request is listed under **To do**. Give a reason, which the organization can see as well. Every decision is listed with person, time and reason in the activity of the organization.
- If Polar or Stripe rejects the key or denies access before issuing a refund, the request and account show the reason. Replace the key or grant the missing permission. You can approve the same request again immediately unless an earlier attempt still has an unknown outcome.
- If the app cannot send an approved refund for about an hour, it returns to you for a decision. The amount stays on hold. If Stripe clearly refuses, it returns at once. If you have already refunded everything at Polar yourself, the next attempt books it. Approving again first looks for a refund that already exists. For your own sales through Stripe you can also transfer the money yourself and book it with the bank reference.
- Once the provider accepts a refund, the amount stays on hold until the matching receipt arrives. Neither the original payment nor a different partial refund completes the request. The app will not send it again if the provider temporarily stops listing it.
- If Polar does not answer a refund request, the app keeps the amount on hold and checks for the refund without resending the request. You can decide again after two checks find no refund, at least 24 hours after the request and at least an hour apart. Before approving again, open the order shown in Polar and confirm that it has no refund. The app records who checked and when.
- If Stripe gives no clear answer, for example after a lost connection or a server error, the refund may already be on its way. You cannot decide then, and the request names the reason and the time from which you can decide without an answer. The request goes on with the same key for up to 23 hours. After that the app only reads and books a refund it finds on its own. If it finds none twice, at least 24 hours after the last order and an hour apart, it is your turn again. Before you approve again or transfer the money yourself, you open the payment at Stripe and confirm that it shows no refund. Person and time are recorded.
- If the bank sends a refund back later, the customer gets the amount back as balance.
- While a dispute is open, the organization cannot spend anything.
- If amount and order do not match, nothing is booked and a case to check appears.
- If you move to another account at the provider, the old one stays readable until its open purchases are settled.
