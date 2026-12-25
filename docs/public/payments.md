# Top up the balance

Organizations can buy balance themselves once the operator has switched on a payment provider. Without a provider nothing changes: there is no button to top up and no contact with Polar or Stripe.

## Buy balance

1. Open **Team and balance** → **Balance** and choose **Top up balance**. Owners, admins and members with access to billing can do this.
2. Choose €10, €20, €50, €100 or €200 net and confirm that you are buying for a business. Private customers cannot buy balance yet.
3. Pay on the provider's page. With Polar you also see the tax of your country there.
4. You come back and see whether the money has arrived. If the connection breaks, nothing is lost. The payment is booked by the next day at the latest, so do not pay again.

Every payment is listed under **Top-ups**. If Polar is the seller, you also find its invoice there.

## Invoice details and invoices

If the operator sells the balance, the first top-up asks for the invoice details of your company in the same window: company name, address and country, and if you like a VAT number, an email address for invoices and an order number or cost center. If something is missing or your country is not possible, the window names the reason. The total with tax appears once the details are complete.

The **Invoices** tab under **Team and balance** lists all invoices. It appears once this installation sells balance itself or you have received an invoice. Select an invoice to see it, view it large or download it as a PDF. The PDF also contains the invoice as data (ZUGFeRD), so accounting software can read it.

- The invoice is sent by email as an attachment after the payment, to the address from the invoice details or otherwise to the person who bought. You can send it again.
- You change the details in the tab. If the name or address on an invoice is wrong, choose to issue the invoice again. The amounts stay the same. If the tax would change, you need a refund and a new purchase.
- A refund or a charged-back payment adds a correction that names the original invoice.

## Refunds

You can request a refund of unused purchased balance in the list. The amount is on hold until the operator decides. After approval the money returns the way you paid.

If someone disputes a payment at the bank, the organization cannot spend anything until the bank has decided.

## For operators

Under **Admin** → **Payments** you set up Polar and Stripe, each separately for test and live. Keys are stored encrypted and never shown again.

|                         | Polar                         | Stripe                          |
| ----------------------- | ----------------------------- | ------------------------------- |
| Seller                  | Polar                         | you                             |
| Tax                     | set by Polar                  | from your details as the seller |
| Invoice to the customer | written by Polar              | written by this installation    |
| Needed to switch it on  | a key and the ID of a product | a key and your seller details   |

### Polar

Create a one-time product at Polar. Its price does not matter, the app sets it for each purchase. The key belongs to the organization and needs these permissions: `organizations:read`, `products:read`, `checkouts:read`, `checkouts:write`, `orders:read`, `refunds:read`, `refunds:write` and `disputes:read`.

With the source at hand you can also pipe in existing Polar credentials, so that they never appear on the screen or in the command history. The input holds `POLAR_ACCESS_TOKEN` and, if you have one, `POLAR_WEBHOOK_SECRET` as `KEY=VALUE` lines:

```sh
corepack pnpm payments:import < polar.env
```

Without `--production` this writes to the local development database. With it the command needs `CF_DB_HOST`, `CF_EPOCH` and `CF_SECRET_DIR`. Add `--sandbox` for a test token and `--replace` to exchange stored credentials. The command only reads from Polar, stores the credentials encrypted and leaves the provider switched off. It names missing permissions. Then switch Polar on under **Payments** and delete the file.

### Stripe

Use a secret key. A test key only fits test. A restricted key must be able to write checkout sessions and refunds, and to read payments, charges, disputes, balances and its own account.

### Seller details

For your own sales through Stripe or bank transfer, enter who sells under **Payments** → **Seller**: name with legal form, address, email for questions, tax number or VAT number, taxation, tax rate and the prefix of the invoice number. Nothing about the taxation is preselected. Clarify it with your tax adviser. Without these details neither Stripe nor a bank transfer can be used, not even for a test, and the window says so.

- Every change is a new version. Invoices already written keep the details they were written with.
- If you take back **Allow own sales**, Stripe is switched off. Turning it on again does not switch Stripe on by itself.
- Without a VAT number, or as a small business, you only sell to companies in Germany. Companies in other EU countries need a confirmed VAT number. Outside the EU only Polar sells.
- Set up the mail server so that customers receive their invoices by email. Without one they only find them in the app.
- Invoices are kept until the end of the eighth year after they were issued and then deleted. If a tax audit is running, pause the deletion in the same window.

### Messages from the provider

An address for messages is not required. Payments are also booked when the customer returns, and compared with the provider once a day. If the installation can be reached at a public https address, the window shows an address for messages after saving. Payments are then booked at once even if the customer closes the window.

| Provider | Events                                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Polar    | `checkout.updated`, `checkout.expired`, `order.paid`, `order.updated`, `order.refunded`, `refund.created`, `refund.updated`, `dispute.created`, `dispute.updated`                        |
| Stripe   | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, all `refund.*` and all `charge.dispute.*` |

### Test and live

A test purchase runs through everything, but adds no usable balance. Live can only be switched on once you have noted who clarified the tax treatment of the balance, and when. If you remove the note, no new purchases start. Payments that have already begun are still booked.

### Bank transfers and cases to check

- Book a verified transfer with **Book a bank transfer**. This needs your seller details and the invoice details of the organization. The same bank reference never books twice. You do not have to be a member of the organization.
- Decide on refunds under **Payments**. Every decision is listed with person, time and reason in the activity of the organization.
- If the provider does not accept an approved refund for about an hour, it returns to you for a decision. The amount stays on hold. If Stripe clearly refuses, it returns at once. Approving again first looks for a refund that already exists. For your own sales through Stripe you can also transfer the money yourself and book it with the bank reference.
- If Stripe gives no clear answer, for example after a lost connection or a server error, the refund may already be on its way. You cannot decide then, and the window names the reason and the time from which you can decide without an answer. The request goes on with the same key for up to 23 hours. After that the app only reads and books a refund it finds on its own. If it finds none twice, at least 24 hours after the last order and an hour apart, it is your turn again. Before you approve again or transfer the money yourself, you open the payment at Stripe and confirm that it shows no refund. Person and time are recorded.
- If the bank sends a refund back later, the customer gets the amount back as balance.
- While a dispute is open, the organization cannot spend anything.
- If amount and order do not match, nothing is booked and a case to check appears.
- If you move to another account at the provider, the old one stays readable until its open purchases are settled.
