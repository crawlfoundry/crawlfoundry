# Connect to Crawl Foundry

**Connect is optional.** You can link your local installation to your Cloud account for free. Before confirming, check which organization will pay for future purchases and review the [monthly limit](#connect).

Installations running 0.0.5 or 0.0.6 keep their existing offers. New products such as local search volume appear only when both sides support them.

With Connect you can [measure visits to your website](#measure-visitors-with-connect) even if your installation is only accessible locally. For enabled services you can buy SEO data with your Cloud balance. You see the maximum price before you buy. You can still use [your own provider account](providers.md). If you cancel a switch to Connect, setup still shows your current sources. Under **Email** you can set up your own mail server even while connected.

Connect checks each product separately. Depending on your connection, you can buy local search volume, Google profiles and reviews, search trends, individual search results and their history, figures for multiple domains, Maps results and answers from the ChatGPT and Gemini apps. If a product is unavailable, the preview explains why and shows no price. If a reply is lost, your installation looks up the original order by number. It does not buy it again.

For [tools](tools.md), the preview shows your available Connect balance and the maximum price including the 40% markup. If the balance is too low, the operator can top it up from the preview. The confirmed exchange rate applies to the whole order. If a service is busy and confirms there was no charge, your installation retries after a minute, up to three attempts in total. If one answer is missing, you still get the other results.

Depending on your connection, you can buy company descriptions and review replies through Connect. You can still use your own model account for both.

If your connection offers website analysis in Knowledge, you see the payer, available balance and maximum price before you confirm each order. Only changed excerpts go to a model that does not retain them. Up to ten pages share a request. You pay only for usable results your installation collects, even if it disconnects before settlement. If the buyer loses access before collection, the group stays free and the analysis stops. A valid result with no supported statements counts as one paid group. The analysis continues with the remaining groups. Your spending report shows the cost under Website analysis. The total is rounded once. If you stop after two groups and confirm a new analysis, unchanged pages from those groups are free.

If three texts are lost or have been pending for four minutes, Connect pauses new texts until midnight UTC. Measurements and tools stay available.

Connect counts paid answers at or below the maximum price across all connections of the same payer if they are unusable or left uncollected at closing. After 20 such answers in a day, AI measurements and tools also pause until midnight UTC.

Answers above the maximum price are free for you and count only against the affected connection. After 20 such answers in a day, all purchases on that connection pause until midnight UTC. Your other connections can still make purchases.

After a confirmed free refusal, your installation retries app questions later. If a receipt is missing, it only looks up the receipt. After a restore, it releases outstanding reservations for checks, local search volume and app answers once they are eight days old. Settled purchases stay paid.

Before sending a request for a company description or a draft reply to a review, your installation checks your sign-in again. If you have signed out, it stops the request. If a program placed the order, its original connection must still have permission to buy it.

When Connect offers these texts, your balance will pay once your installation collects a usable text. This also applies if the connection ends before the order closes. Unusable or uncollected texts are free. While a company description is in progress, another click will show its status without buying it again.

If you permanently delete a summary and buy another for the same audit, the new text will appear as a separate note. Your spending report will show each charge once. An order older than eight days will close locally if the connection has ended or has had no confirmed contact for eight days. This releases the local reservation. Any charge already made by Connect still applies.

## Connect

The request lasts 15 minutes. If it expires, choose **Back to the installation** and start the connection again. Your account stays in place. A confirmed connection lasts until either side disconnects. The installation rotates its key automatically.

**Before pairing**, check who will pay. The default spending limit is €100 per month. Pairing itself is free. The limit must be above €0 when you pair, even if you only want to measure visits. Pairing again [stops existing Connect measurement](#pause-purchases-stop-measurement-or-start-over) for every website on this installation.

1. During setup, choose **Connect** under **Services → Crawl Foundry Connect**. Later, open **Settings → Operator → Crawl Foundry Connect** and choose **Connect to Crawl Foundry**.
2. Sign in or create a Cloud account. Registration returns you to the pending request. You still need to confirm the connection. Check the installation address, paying organization and monthly limit. Select **Change** to adjust the organization or amount. Only an owner of the paying organization can confirm.
3. Back in your installation, check access under **Connect → Organizations**. On first pairing, one organization owned by the operator can immediately spend up to the full monthly limit. Other organizations need separate approval.
4. To measure visits only, choose **Access → Measurement only** for the relevant organization and save. To block new purchases for the entire installation, choose **Connected installations → Edit → Pause purchases** for this installation in the paying account.

Also check the [source of SEO data and AI answers](#switch-between-the-balance-and-your-own-key). If you have no credentials of your own and have not yet chosen a source, the installation may select Connect automatically.

The installation always contacts Crawl Foundry itself. It needs outgoing HTTPS, but no public address and no open port.

### Connect while installing

In your organization's settings at Crawl Foundry, choose **Connected installations → New installation**. Check the default monthly limit of €100 and select **Change** to adjust it if needed. The command includes your approval. Keep it private and run it on the new server. The code is valid for one hour and works once. Then check access as described in steps 3 and 4 under [Connect](#connect).

## Measure visitors with Connect

Your installation can stay on `localhost`. Visitors’ browsers send measurements directly to Connect, which stores them at the location shown. Connect processes the IP address and browser information to distinguish visits. Your installation retrieves reports over the paired connection and saves them locally.

You need permission to manage the website. The installation must be paired with Connect and shared with the website’s organization. **Measurement only** is sufficient and prevents the organization from buying through Connect. With **Measurement and purchases**, the monthly limit you set applies to purchases. Both options require separate confirmation of external storage for each website. **Measure with Connect** appears only if Connect offers measurement and the website has no visitor source yet.

Depending on your setup, you can select **Other options** to connect your own Umami or measure on your server. For local measurement of a public website, visitors’ browsers must be able to reach your installation over HTTPS. Existing sources and their history never move to Connect automatically.

### Set up the script and consent

1. Open **Overview → Visitors → Set up monitoring**. Under **Who counts your visitors?**, **Measure with Connect** is preselected.
2. Check the domain, storage location and HTTPS address. If the details are correct, choose **Confirm** once. Only then does your installation send the domain to Connect.
3. Choose **Copy script**. Replace any existing Umami script and include the new script only once. If you place it directly in the `<head>`, the measurement server receives the IP address and browser information as soon as the script loads. `defer` only delays execution. To avoid any contact before consent, have your banner load the script only after the visitor agrees.
4. Explain what you measure in your banner. This includes page views with page paths, referral sources and browser languages when available, click targets and areas, scroll depth and performance data such as load and response times. The examples under **Tracking script** switch these measurements on or off together. They work for local measurement too.
5. Choose **Copy consent code**. Have the banner run both lines on every page once the visitor has given consent. This includes saved consent that is still valid. The first line sets `window.crawlFoundryConsent` for a script that starts later. The second sends the `crawl-foundry-consent` event to a script that is already running.
6. Choose **Copy withdrawal code**. When visitors withdraw consent, have the banner run both lines in every open tab of the website. The event only affects the current window. Recheck consent on `pageshow` and when visitors return to a tab. Run the withdrawal code if consent is missing or has expired.
7. Open a public page and give consent. If **Do Not Track** or **Global Privacy Control** is active, the tracker sends no measurements even with consent. Wait for any countdown to finish, then choose **Check installation**. Checks are at least 30 seconds apart. Look for **Page view received**. **Check script** only scans the HTML and may miss a script loaded later by the banner.
8. To retrieve reports even when the browser is closed, choose **Connection → Enable daily report**.

On the first day you can see visits in the live view. Reports cover completed UTC days only. Values for dates before setup stay blank.

### Transfers and daily limit

If setup fails after confirmation, choose **Try again** to keep the same source. If a website has many click targets, Connect transfers counts in batches. With the default setup, transfers continue even with the browser closed as long as your installation is running. Choose **Refresh** to resume from the last saved batch. Measurement never switches to your local installation automatically.

For click and scroll depth reports, Connect counts up to 50,000 distinct combinations of page path, event and target per website per UTC day. Repeated clicks on the same link on the same page increase the same count. Once the limit is reached, existing counts still increase, but new combinations are missing for the rest of the day. These gaps remain even after the transfer finishes.

Your installation can retrieve these counts for the current UTC day and the preceding 31 days. Connect removes older counts in batches. If your installation stays offline longer, gaps may remain in your history. This window applies to click and scroll depth reports. Umami stores visit statistics separately.

### Pause purchases, stop measurement or start over

- **Pause purchases** blocks only new purchases. Visitor measurement and report retrieval continue.
- If the operator chooses **Stop everything**, new supplier purchases through Cloud and Connect stop, including individually approved purchases. Requests already sent can still be billed. You can still run paid Cloud audits and top up your balance.
- **Turning monitoring off**, archiving a site or moving it to the trash pauses measurement. Existing data stays in place. Measurement resumes when the site is restored and monitoring is enabled. If Connect is temporarily unreachable, your installation retries the latest setting later. Collection can continue until Connect receives the pause. Remove the script if measurement must stop immediately.
- **Disconnecting or pairing again** stops existing Connect measurement for every website on this installation. If one organization loses access, only its sources are affected. Existing local reports stay in place. Pairing again or granting access again does not reactivate the old script.
- **Disconnecting a visitor source** also deletes its local reports. Choose **Connection → Manage → Disconnect** and confirm with **Disconnect source**. Other sources stay in place, even for the same domain.
- **Assigning a website to another client in the same organization** deletes its Connect source and local history and requests deletion at Connect. Save any reports you need before the change, remove the old script and set up measurement again afterwards.

Remove the old script from your website as soon as you stop measuring. If Connect is unreachable when you disconnect a source, your installation queues a deletion request with the source and pairing IDs. The script may continue measuring until the request reaches Connect. As soon as Connect processes the request, it blocks collection and report retrieval for the affected sources. It then deletes click and scroll counts in batches before removing the visit data from Umami.

To start over after a permanent disconnect, first check the new pairing and the organization’s access. Disconnect the old visitor source if you are ready to delete its local history. Only then can you choose **Set up monitoring** and confirm **Measure with Connect** again. Install the new script and check for the first page view.

## Questions through Connect

You can [check question sources](mcp-research.md#question-sources-through-connect) for free if the operator has enabled purchases for your organization. Connect reports whether you can limit Google questions to those with monthly searches. For AI questions it lists the available countries, languages and platforms. Connect caches the list for one hour and checks access each time. No topic is sent and no funds are reserved.

The “Only with demand” filter excludes questions with zero or unknown demand. The highest figures come first. Google uses Google search volume. ChatGPT demand is an estimate based on similar Google questions. The two figures are separate. The filters do not change the price per request or row. Older installations can still place their usual orders.

## What a purchase costs

You see the maximum before every purchase. Connect reserves that amount in your balance. You pay only for requests the supplier answered. Connect releases the rest. The price includes the margin of Crawl Foundry on the supplier's price. Without a balance no purchase starts. Existing data stays visible.

Checks and local search volume still count against your limits at the reserved amount while your installation waits for the final receipt. This also applies if you set a limit during that time. The receipt replaces the reservation with the actual charge. Your spending report groups app answers with the other answers from the same run.

For a single AI check, REST and MCP show the available amount and how much is missing if the balance is too low.

The provider still bills you directly for purchases through your own key.

When Connect restarts, it saves answers to purchases already sent and finishes any payment in progress. It checks missing receipts again after the restart. You do not need to order again.

## Limits

Once the paying organization pauses or disconnects a link, Connect stops accepting purchases and new requests for open orders on that link. A preview does not reserve funds. Requests already sent can still be billed once. Any unused amount returns to the available balance when the order closes.

If an installation closes a purchase priced in credits before collecting the answer, the buyer pays nothing for that answer. It counts toward the daily limit for unusable answers across all connections of the paying organization.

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

A [run of AI visibility](visibility.md) never costs more than the confirmed maximum, even when it uses both sources. For writing, you can choose Connect when available or use your own account.

## Programs, reports and exports

[Programs connected through the API or MCP](mcp.md) use data from Connect like data of your own account. They see the price, buy within their budget and read what was bought. The budget, the limits of this installation and the limit of the payer apply together.

Improved usage rights still apply to earlier purchases when new sales are paused. The rights on your connection also apply to texts and website analysis. Crawl Foundry states for each kind of data whether programs, reports, exports and other websites may use it. Your installation fetches this statement every few minutes, so there is nothing to set up. A new permission also covers data you bought before and costs nothing. If a permission ends, programs no longer get this data. People still see it in the app.

## Email via Connect

Open **Settings → Operator → Providers**. The **Email** list shows who sends each kind: Connect, your mail server, a link you pass on or nobody. Where it says **Connect**, an active connection can send account codes for sign-up, password resets and address changes, along with account and operator notices. No credit is needed. A verified active owner of the paying organization is required. Saving your own mail server stops Connect delivery. Your server does not take over queued messages. Alerts remain available in the app.

### Customer reports

Once your public installation address is verified, Connect asks each new recipient once per agency and domain. The email and page show the domain and verified address. Opening the link changes nothing. Click **Receive reports** within 14 days. You get the latest selected report once if it is still shared. Scheduled reports work the same way.

Your approval covers future reports for that domain. The organization paying for Connect can ask again for a different domain. Without a reply, the organization must wait 30 days before asking the same address again.

**Not my report** and **Unsubscribe from reports** permanently stop all reports and questions from that organization. Open the link in the email and confirm the change. It covers every domain and connection. The link still works after disconnection and after more than 30 days.

The subject names Crawl Foundry and the domain. Every report email includes the verified address and an unsubscribe link. Use your own mail server for a custom sender name, reply address, note or PDF. It takes precedence and skips the question.

**Send by e-mail** shows who gets reports immediately and who still needs to agree. **Sent so far** shows why delivery is waiting and what happens next for each address. You see when Connect asked and when it will retry or check again, in your time zone. **Client delivery** shows replies for scheduled reports.

Each organization and each payer can send up to 20 new questions per UTC day. Lower shared limits still apply. Bounces and complaints can pause delivery. Reports wait up to 14 days during an outage or if Connect stops offering delivery. Adding your own mail server ends pending Connect deliveries immediately. Check that recipients still want reports before sending again.

With **Delivery still uncertain**, Connect only checks the receipt. The link already works while sharing remains active. Checks stop 14 days after submission. Ask the recipient whether the report arrived before sending it again.

### Invitations and website transfers

Connect checks the public HTTPS address of your installation before sending links. Team and operator invitations last seven days. A new account also needs the code sent to the invited address. A website transfer link lasts 24 hours. After the current owner confirms, the new owner gets a link to the dashboard. If the address is private, local or unverified, copy the link and share it directly with someone who can reach the installation. A local address on your own computer only works there. With older versions, use your own mail server or share a team or transfer link manually.

Invitations, transfers and receipts share a limit of five messages per UTC day until a real, unrefunded top-up is at least seven days old, then 20. Per address, up to three invitations, transfers or requests to confirm alerts or reports from one payer can remain unanswered in 30 days, up to twelve across payers. Receipts do not count as unanswered. Accepting an emailed invitation or transfer, or confirming **Allow more invitations** in that message frees its slot. The latter does not accept an invitation or lift a block. Check delivery in the team or transfer view. If it fails, choose **Copy link** and share the link directly.

Operator notices via Connect go to the verified address of the person who approved the connection. They contain no website details. Older installations can still use this delivery method.

**Alerts and summaries** go to the members selected in the schedule. Each must have a verified email address and access to the website in the same organization. The installation checks again before sending. After five immediate alerts in a day, further alerts go into the next summary for that website and event type. Deleting a schedule removes only its entries. Your own mail server takes priority and includes the schedule name, reason, link and unsubscribe instructions.

Before the first alert for each address and connection, Connect asks if you want to receive alerts. There is no link to the installation in the question. Open the Connect page and choose **Receive alerts** within 14 days. Confirm only if you expect alerts. Connect waits at least 30 days before asking again. It keeps confirmation with a keyed digest of the address until the connection ends.

When you update, pending alerts without a record of the recipient’s access are marked as failed. The app shows when confirmation is pending. Alerts wait up to 48 hours for confirmation or service recovery. After that you can read the notification and the reason in the app. This also applies if Connect does not offer these emails. Unsubscribing from notices also stops those events from reaching you as alerts.

Connect receives the recipient address, language, event type and ID, domain and count. Names, custom text and report figures stay on your installation. Connect can include a dashboard link only after verifying your installation’s public address. Follow the link at the end of the email to **Unsubscribe from alerts** or **Resume alerts**. This applies to the address across installations using Connect. Sign-in codes and operator notices continue.

The **Today** column counts accepted messages by kind since midnight UTC. Pending and failed messages are excluded. The bar shows how much of the daily limit is used. The colored segment marks this row’s share. Alerts, summaries, reports and their confirmation requests together can use up to five emails per payer and installation per day. The cap rises to 60 once both the connection and an unrefunded top-up are at least seven days old. These messages together can use up to 60% of the global daily allowance. Invitations have their own lower cap. Reserves and recipient and payer limits also apply. A missing limit means it is unknown or there is no cap. Your own mail provider may have separate limits. When no signup codes are left, new requests appear under **Sign-up**. Check that you know the person before approving them. Existing codes and invitations keep their original requirements.

Use **Test email** to send a message to your verified operator address. Wait at least one minute before the next test. Connect includes test emails in the code allowance.

Delivery is free. A payer can have ten active connections. Existing connections remain active. All installations of a payer share 20 emails per UTC day until a real, unrefunded top-up is at least seven days old. Free accounts and starting credit never qualify. The last 20% of the shared daily limit is reserved for older payers. Each installation can send up to 20 emails using the new templates per day for seven days, then 100. Ordinary account messages such as account notices start at a maximum of twelve. Eight of the first 20 are reserved for sign-in codes, password resets, address changes and invitations, including website transfers. Three of these slots stay available for password resets and address changes.

For one address, one installation can send one code every 45 seconds and ten codes in 24 hours. One payer can send up to 20 codes per address in 24 hours, with a total of 50 across payers. If the installation distinguishes visitors, each network can request three codes per address in that time. Password reset requests have their own counter. Other account messages, alerts including summaries and their confirmation requests, and invitations including transfers and reports have separate limits of one every 45 seconds and five per 24 hours per installation, up to 20 across installations. Plus tags and dots in Gmail names do not increase the limits. Delivery still uses the address you entered.

Connect pauses delivery for one payer if more than 10% of at least 20 messages bounce permanently in seven days or if two complaints arrive in that period. The operator gets a notice and can resume delivery after review.

There are also up to 50 operator and activity notices per connection and per payer per UTC day, ten reserved for warnings. All email counts towards the paying organization’s limit of 200 or 80% of the shared daily limit, whichever is lower. The default shared limit is 1,000. When a limit is reached, notices wait until the next UTC day. They expire after two days. You get one notice per event and run, even with both immediate delivery and digests.

If the delivery service is busy or temporarily unavailable, Connect retries valid codes and invitations with the same message ID to prevent duplicates. Notices wait during temporary connection issues. If the mail server refuses a message, Connect makes up to five attempts in total. If acceptance is uncertain, the message is never submitted again.

**Unsubscribe from notices** applies to you across all connections. Select **Resume notices** on the confirmation page to undo it. If another owner approves the connection, your old link cannot change their preference.

Use the link at the end of a message to block all Connect email, including codes. Open the same link within 30 days and choose **Unblock address** to undo your block. After that, or after a permanent delivery failure or complaint, contact the operator. Pausing, disconnecting or running two copies with the same connection also stops codes. Stop the extra copy and reconnect the installation you keep.

For notices the relay clears the address hash and provider ID after 30 days. It keeps the event ID, template, language, status, timestamps and unsubscribe proof until 30 days after disconnection to prevent repeat deliveries.

## What is transferred

For links, Connect verifies the installation address with a signed reply. It receives the link token for invitations and transfers and shows only the verified domain. It does not receive personal, organization or website names for the message. It builds the link itself and passes the message to Resend. It keeps the verified address with the connection and the recipient’s response with the delivery record. It does not store the token in that record.

For reports, Connect receives the address, organization ID, domain, language and event ID. The name stays on your installation and renaming the organization leaves consent intact. The unsubscribe link contains a random reference. To let you unsubscribe from an older email, Connect retains the link to your subscription with the domain, installation address and protected identifiers. For alerts and summaries, it retains the link to the protected recipient address. Only after confirmation does it receive the parts needed to build the report link. Resend receives the message and retains email data for 30 days. Connect stores protected identifiers and the subscription decision separately from the 30-day delivery history. Connect removes unanswered questions after 30 days and approvals when the connection ends. A refusal remains as a protected value without a readable address. Report contents stay on the installation.

For account email, Connect receives the recipient address, template, language, event ID and any code. Resend receives the address and message, including any code, and returns delivery updates. Resend retains email data for 30 days. Connect passes the code through without storing it. For 30 days it stores the delivery status, timestamps, template, event and connection IDs and a keyed digest of the address. Only a replay fingerprint and result remain while the connection is active. The block list keeps the digest and reason indefinitely until unblocked. Browser tickets and passwords stay on your installation.

For [visitor measurement](#measure-visitors-with-connect), the public script includes a website ID and a verification code for the domain. Connect forwards page views and performance measurements to a dedicated Umami service along with browser information and the IP address supplied by the proxy. Umami processes session and visit IDs. Connect returns a cache value to the browser for subsequent requests. The live view displays no visitor IDs.

The script counts clicks and scroll depth separately. For internal links, it records the page path without the query string or fragment. For external links, it records only the protocol, host and port if present. It assigns clicks to one of 40 areas and skips clicks inside forms.

The script briefly holds these counts in the open tab and sends them to Connect in batches, about every five seconds or when the page is hidden. If a batch fails to reach Connect, the script does not resend it. Withdrawing consent discards unsent counts in that tab. Data already sent remains unaffected.

Crawl Foundry receives your installation address when you pair it. Purchases send an order number and, depending on the request, search terms, domains or questions for AI models, along with country, language and device. This includes any names or other personal details you enter in a request. Crawl Foundry deletes purchase results as soon as your installation has collected them, otherwise after seven days at the latest. The receipt of the purchase is kept.

## When something does not work

| Message                         | What it means and what helps                                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Crawl Foundry cannot be reached | Existing data stays visible. Open orders continue once the connection is back. Nothing is bought twice.                                                                              |
| Waiting for you                 | The installation was restored from a backup. Confirm that the former one no longer runs.                                                                                             |
| Active twice                    | Two copies of the same installation buy at the same time. Purchases are paused. Stop the copy that should not keep running and choose **Connect again** in the other one.            |
| Paused                          | An owner of the paying organization has paused purchases. They release them under **Connected installations**.                                                                       |
| A program gets `not_shared`     | Crawl Foundry has not allowed this use yet, or your installation has not asked since. Update the installation and open **Settings** → **Operator** → **Crawl Foundry Connect** once. |
| A purchase is **under review**  | The outcome is still open. The amount stays reserved for at most 24 hours and is then settled by the actual result. Do not order again until then.                                   |

### Balance and welcome credit

Under **Team and balance**, the amount next to **Top up balance** is what you can spend now. If the total balance is higher, you see both amounts. Funds set aside for running jobs or a daily limit can reduce the available amount. Your installation's monthly limit only caps spending.

If the Cloud offers **Request €5 starting balance**, check the organization name before you confirm. The offer applies once per person across Cloud and Connect. The first €5 is valid for 30 days. Until you top up at least €10, you can use up to €2 a day. A successful top-up of at least €10 in net credit before the displayed deadline adds another €5 once. Saving a card alone does not qualify.

### Why nothing is bought

If your balance or a limit stops purchases, the installation names the reason. Everything about the balance is also shown under **Connected installations**:

- **No balance:** Choose **Add funds**. If your browser is signed in to another account, choose **Switch account** and sign in with the Cloud account you used to approve Connect. The top-up link stays open. After paying at Crawl Foundry, **Back to the installation** takes you back, and purchases work again there within seconds.
- **An amount is due:** An earlier payment was taken back after part of it had been spent. Add funds, the open amount is settled first.
- **Balance locked:** A payment is disputed or under review. Adding funds does not end this. Purchases already sent are still settled.
- **Monthly or daily limit used up:** Raise the limit or wait for the next month or day (UTC).
- **Crawl Foundry is not selling data right now:** Your balance stays untouched and you have nothing to do. A confirmed price stays valid until it expires.

If Crawl Foundry cannot accept a purchase after you confirmed it, the order ends at once, its reservation is released and nothing is charged.

## Open sales

For sales through the former pairing, run `check-recovery` on the original selling installation. Wait for sales still in progress. For an unresolved sale, [check the original invoice with `check-invoice --grant`](invoice-check.md#check-sales-to-connected-installations). Both states block backups. Never repeat the purchase.

If a late invoice matches, use `reconcile-connect` on the selling installation. Use the original receipt format for `reconcile-cloud` with `agreement` and `accountHash` in place of `order` and `accountId`. This records the supplier cost. Deleted results stay deleted and the payer is not charged.

```sh
node dist/cf.mjs reconcile-connect --home DIR --email OPERATOR --organization ID --workspace ID --grant GRANT --receipt FILE --confirm
```

Run `check-recovery` again. Without a matching receipt the sale remains unresolved.

## Leave the former Connect profile

Installations that used the former pairing with a provider profile switch once with `node cf.mjs release-connect --home DIR`. Without `--confirm` the command changes nothing and names what is lost: there is no way back, metrics bought with the former profile are no longer shown and schedules need a new confirmation. Receipts stay. Then repeat it with `--confirm` and connect again under **Settings** → **Operator** → **Providers**.

## Disconnect

If you only want to block new purchases, choose **Pause purchases**. Disconnecting [also stops visitor measurement through Connect](#pause-purchases-stop-measurement-or-start-over) for every website on this installation. Remove the scripts from the affected websites.

Either side can disconnect at any time, in the installation under **Settings → Operator → Crawl Foundry Connect** and at Crawl Foundry under **Connected installations**. Purchases already in progress are still settled. Your balance stays at Crawl Foundry.

If you later connect the same installation to the same organization again, your previous purchase receipts remain available. You need to [set up visitor measurement again](#measure-visitors-with-connect).
