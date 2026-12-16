# Test credit, refunds and disputes

This exercise runs in a local demo with a temporary database. All amounts, taxes and fees are fictional. No external payment takes place. Checkout stays disabled in standard installations.

## Review a top-up

Build the web app, then start the demo from the project directory.

```sh
corepack pnpm build
corepack pnpm demo --simulate-payments
```

Open the loopback address printed in the terminal. Choose **Open demo** and go to **Organization → Balance**. Anyone with local access can choose a sample profile. Use fictional data only. Ctrl+C removes the temporary demo and all sample receipts.

1. Under **Top up test balance**, select €20 in net credit and choose **Review top-up**. The total including test tax is €23.80. This creates a time-limited test order.
2. Check the organization, amount and expiration time. Only the person who placed the order can choose **Confirm test payment**. The €20 appears in the balance when the server verifies the payment receipt. The test fee is shown separately.
3. If the response is lost, retrieve the same order and check its receipt. A duplicate confirmation cannot increase the balance twice. A conflicting delivery leaves the original posting intact.

## Follow the balance

An owner can request a full or partial refund of the available credit on a receipt. The requested amount stays blocked until a decision. Declining releases the hold. Confirming a €2.15 net refund in this example leaves €17.85 of the purchase. Conversion from gross refunds uses the cumulative total to avoid residual rounding differences across partial payments.

An open dispute blocks the remaining credit. Losing a dispute after spending some credit may leave a debt. If the decision is overturned later, the credit takes previous refunds into account. Inspect the receipt and available balance after each step. A rejected request, a released reservation and a refund affect the balance differently.

Combine both demo options to include fictional keyword orders. The [monthly customer statement](billing-report.md) reports consumption separately from top-ups.

```sh
corepack pnpm demo --simulate-payments --simulate-keywords
```

## Operating boundary

The internal simulator signs sample receipts. The receiver checks the delivery window, account, test mode, price and tax versions and the matching order. A refund arriving before the payment waits for its confirmation. There is no public payment endpoint or live checkout.
