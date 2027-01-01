# Managing people

The operator of the installation manages its accounts. Owners of organizations manage only their own team.

| Action           | Effect                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Block            | Sign-in, sessions and keys end at once. Schedules and agents of this person pause. Their open invitations are withdrawn. Purchases under way finish. |
| Unblock          | The person can sign in again with the same rights and the allowance last set by the organization. Earlier sessions and keys stay ended.              |
| End all sessions | The person has to sign in again on every device.                                                                                                     |
| Send reminder    | The person requests a code through **Forgot password?**. The reminder contains no code or link and leaves their password unchanged.                  |
| Delete           | The account ends for good. Orders, receipts and history stay without name and address.                                                               |
| Invite           | The person receives a link to one organization by email.                                                                                             |
| Give credit      | The amount goes to an organization, never to a person. At most €500 per booking.                                                                     |

- **Second step → Reset** lets a person in again who lost phone and spare codes. It needs a reason and ends all sessions. Make sure that it really is this person asking.
- New accounts need an invitation until you [let people sign up](installation.md#let-people-sign-up).
- The operator sees administrative data: organizations, roles, last sign-in and spending. Passwords, keys, IP addresses and mailed links are never shown.
- The operator cannot block or delete their own account. An owner is deleted only after the ownership was transferred.
- For reminders and invitations, set up a [mail server](installation.md#email-delivery) or check which messages [Connect](connect.md#email-via-connect) can send. Without a verified public address, copy the link and give it only to the invited person. A new account also needs a code by email. Without delivery you get `mail_unavailable`.
- A deleted organization that still has purchased balance appears under **Organizations**. Refund the amount or approve the deletion with a reason.
- In the Cloud, give goodwill credit only to an organization with an open billing account. Enter a reason. Repeating the same request credits the balance once. The credit counts as a gift and earns no revenue.
- Every action is recorded with person, time and reason. Credit and invitations also appear in the activity of the organization.

## Daily operations

Only the installation operator can check all organizations. In the Cloud you need the second sign-in step. The **Overview** lists pending sign-ups, refunds, payments and gifts that need review, spending limits and delayed work under **To do**. Select an entry to review it and decide. If a check is unavailable, check it again before giving the all-clear.

- **To do** also lists failed test emails sent through Connect. Check delivery under **Providers**. When your server reports a new version, the notice appears here and under **System**.
- Enter a separate reason for each refund or gift. Closing the details after submitting a decision leaves it in progress.
- Under **Organizations**, daily and monthly spending limits show usage including reserved amounts. Linked installations also show their daily limit when set.
- If **Selling and limits** fails to load, the page lists server commands to stop sales. Run the matching command for each affected channel and provider.
- The remaining balance shows how much comes from welcome gifts, bonuses and goodwill credit. Open gift reviews tell you whether to check the address or a refund.
- **Sales and purchases** shows every month like a bill. Compare supplier costs with purchases funded by paid credit. While a month is still running, it is compared with an equally long part of the month before. Deposits, unused balances and gifts stay separate. Daily figures follow UTC. Total supplier costs are rounded up to the next cent once. Individually rounded product costs can add up to slightly more.
- Costs include Prompt Explorer and, on your own installation, purchases through Connect. Open purchases stay visible across all periods. Check the oldest first.
- The daily email subtracts refunds and chargebacks from deposits and adds reinstatements. Uncovered amounts and reported payment fees reduce the margin. Later recoveries increase it. Missing fees can overstate the margin.
- Your OpenRouter monthly limit also covers answers paid from credit and sales through Connect. The maximum stays reserved until the receipt arrives. Check open purchases first if you reach the limit. Stopping sales also stops reserved agent requests before dispatch.
- **Runs and failures** covers the last 24 hours, and up to 31 days through the API. Unresolved runs appear first, including older ones. Failed runs follow, then runs waiting or in progress for at least an hour. Each cause shows the number of runs and organizations, the earliest start and the sum of maximum prices. Open a cause to page through its runs.
- Every organization has its own page under **Organizations** with owner, members, websites and payments. The balance is split into paid in, starting balance and goodwill. A dash means that the ledger does not match the balance right now. You also see what linked installations used this month and the combined maximum cost of open runs. Give credit there as well.
- For an uncertain purchase, keep the order number and check the receipt before you buy again. The run list omits search terms and website addresses.
- Under **Selling and limits** you stop new sales for the affected channel and provider, or for Cloud and Connect together with one confirmation. Orders already sent can still settle. Only a server command can reopen sales. Lower the Connect monthly limit immediately. To raise it, confirm your password and enter your app code if enabled.
- The previous day's report goes to the operator through the configured mail server. It starts enabled in the Cloud and disabled on your own installation. Turn it on or off with the envelope next to the month under **Sales and purchases**. Hover over it to see the recipient. You keep getting warnings.
- An update notice is informational. Follow the [update policy](update-policy.md) on the server.
