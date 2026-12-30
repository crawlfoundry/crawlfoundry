# Connect to Crawl Foundry

**Connect is not yet open to new customers.** This guide applies to self-hosted installations with Connect access.

With Connect you can [measure visits to your website](#measure-visitors-with-connect) even if your installation is only accessible locally. You can also use your Crawl Foundry balance to buy SEO data and AI answers without an account of your own with a data provider. Connect is optional, and [your own provider account](providers.md) still works.

Company descriptions and review replies are not available through Connect. You can still use your own model account for both.

Website analysis in Knowledge also remains disabled through Connect. Once available, you will see the payer, available balance and maximum price before you confirm each order. Only changed excerpts go to a model that does not retain them. Up to ten pages share a request. You pay only for usable results your installation collects, even if it disconnects before settlement. If the buyer loses access before collection, the group stays free and the analysis stops. A valid result with no supported statements counts as one paid group. The analysis continues with the remaining groups. Your spending report shows the cost under Website analysis. The total is rounded once. If you stop after two groups and confirm a new analysis, unchanged pages from those groups are free.

Across all connections of the same payer, Connect pauses new texts, website analyses and agent rounds for the rest of the UTC day after 20 unusable answers that cost Crawl Foundry money. Uncollected answers count when the order closes or expires. Collected answers never count.

Action Center agents are still unavailable through Connect. You can keep using your own model account. Once released, Connect will reserve the confirmed maximum once per run and charge for collected answers together. After an interruption, your installation checks only the receipt. Answers it has not collected stay free. If an order is more than eight days old and the connection has ended or has been silent for eight days, your installation releases the reservation. Existing Connect charges still apply. Pausing prevents another round. Your installation runs the tools and sends the conversation, including tool results, to Connect.

If you have several connections, the model list gives priority to the connection that can pay for agent runs. A newer connection that only shows models stays secondary.

When Connect offers these texts, your balance will pay once your installation collects a usable text. This also applies if the connection ends before the order closes. Unusable or uncollected texts are free. While a company description is in progress, another click will show its status without buying it again.

If you permanently delete a summary and buy another for the same audit, the new text will appear as a separate note. Your spending report will show each charge once. An order older than eight days will close locally if the connection has ended or has had no confirmed contact for eight days. This releases the local reservation. Any charge already made by Connect still applies.

## Connect

**Before pairing**, check who will pay. The default spending limit is €100 per month. Pairing itself is free. The limit must be above €0 when you pair, even if you only want to measure visits. Pairing again [stops existing Connect measurement](#pause-purchases-stop-measurement-or-start-over) for every website on this installation.

1. As the operator, open **Settings → Operator → Providers → Connect** in your installation and choose **Connect to Crawl Foundry**.
2. Sign in to Crawl Foundry. Check the installation address, paying organization and monthly limit. Select **Change** to adjust the organization or amount. Only an owner of the paying organization can confirm.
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
- **Turning monitoring off**, archiving a site or moving it to the trash pauses measurement. Existing data stays in place. Measurement resumes when the site is restored and monitoring is enabled. If Connect is temporarily unreachable, your installation retries the latest setting later. Collection can continue until Connect receives the pause. Remove the script if measurement must stop immediately.
- **Disconnecting or pairing again** stops existing Connect measurement for every website on this installation. If one organization loses access, only its sources are affected. Existing local reports stay in place. Pairing again or granting access again does not reactivate the old script.
- **Disconnecting a visitor source** also deletes its local reports. Choose **Connection → Manage → Disconnect** and confirm with **Disconnect source**. Other sources stay in place, even for the same domain.
- **Assigning a website to another client in the same organization** deletes its Connect source and local history and requests deletion at Connect. Save any reports you need before the change, remove the old script and set up measurement again afterwards.

Remove the old script from your website as soon as you stop measuring. If Connect is unreachable when you disconnect a source, your installation queues a deletion request with the source and pairing IDs. The script may continue measuring until the request reaches Connect. As soon as Connect processes the request, it blocks collection and report retrieval for the affected sources. It then deletes click and scroll counts in batches before removing the visit data from Umami.

To start over after a permanent disconnect, first check the new pairing and the organization’s access. Disconnect the old visitor source if you are ready to delete its local history. Only then can you choose **Set up monitoring** and confirm **Measure with Connect** again. Install the new script and check for the first page view.

## What a purchase costs

You see the maximum before every purchase. It is reserved in your balance, and you pay only for requests the supplier answered. The rest is released. The price includes the margin of Crawl Foundry on the supplier's price. Without a balance no purchase starts. Existing data stays visible.

The provider still bills you directly for purchases through your own key.

When Connect restarts, it saves answers to purchases already sent and finishes any payment in progress. It checks missing receipts again after the restart. You do not need to order again.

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

Improved usage rights still apply to earlier purchases when new sales are paused. Connect grants no rights for texts, website analysis or agent runs while these services await release. Crawl Foundry states for each kind of data whether programs, reports, exports and other websites may use it. Your installation fetches this statement every few minutes, so there is nothing to set up. A new permission also covers data you bought before and costs nothing. If a permission ends, programs no longer get this data. People still see it in the app.

## Email via Connect

Delivery is still disabled. After release, **Via Connect** appears under Email when available. Saving your own mail server stops Connect delivery. Queued notices are lost. Your mail server will not resend the same notice that day. You still need it for codes, confirmations, password resets, invitations and sending reports to other people.

Without your own mail server, notices go only to the verified address of the owner who approved the connection for the paying organization. Only events from the organization the operator used to set up Connect on your installation qualify. Notices cover completed reports, audits and jobs, low balances and operator issues. The installation sends a template number, language and event ID. It also marks the final attempt. The notice includes no website details or links from the installation.

Delivery is free. The daily limits are 50 messages per connection and 50 per paying organization across all connections, with ten reserved for warnings. The overall limit is 1,000 per UTC day. When a limit is reached, notices wait until the next UTC day. They expire after two days. You get one notice per event and run, even with both immediate delivery and digests.

Notices wait during temporary connection issues. If the mail server refuses a message, Connect makes up to five attempts in total. If acceptance is uncertain, the message is never submitted again.

**Unsubscribe from notices** applies to you across all connections. Select **Resume notices** on the confirmation page to undo it. If another owner approves the connection, your old link cannot change their preference.

The relay clears the address hash and provider ID after 30 days. It keeps the event ID, template, language, status, timestamps and unsubscribe proof until 30 days after disconnection to prevent repeat deliveries.

## What is transferred

For [visitor measurement](#measure-visitors-with-connect), the public script includes a website ID and a verification code for the domain. Connect forwards page views and performance measurements to a dedicated Umami service along with browser information and the IP address supplied by the proxy. Umami processes session and visit IDs. Connect returns a cache value to the browser for subsequent requests. The live view displays no visitor IDs.

The script counts clicks and scroll depth separately. For internal links, it records the page path without the query string or fragment. For external links, it records only the protocol, host and port if present. It assigns clicks to one of 40 areas and skips clicks inside forms.

The script briefly holds these counts in the open tab and sends them to Connect in batches, about every five seconds or when the page is hidden. If a batch fails to reach Connect, the script does not resend it. Withdrawing consent discards unsent counts in that tab. Data already sent remains unaffected.

Crawl Foundry receives your installation address when you pair it. Purchases send an order number and, depending on the request, search terms, domains or questions for AI models, along with country, language and device. This includes any names or other personal details you enter in a request. Crawl Foundry deletes purchase results as soon as your installation has collected them, otherwise after seven days at the latest. The receipt of the purchase is kept.

## When something does not work

| Message                         | What it means and what helps                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crawl Foundry cannot be reached | Existing data stays visible. Open orders continue once the connection is back. Nothing is bought twice.                                                                                |
| Waiting for you                 | The installation was restored from a backup. Confirm that the former one no longer runs.                                                                                               |
| Active twice                    | Two copies of the same installation buy at the same time. Purchases are paused. Stop the copy that should not keep running and choose **Connect again** in the other one.              |
| Paused                          | An owner of the paying organization has paused purchases. They release them under **Connected installations**.                                                                         |
| A program gets `not_shared`     | Crawl Foundry has not allowed this use yet, or your installation has not asked since. Update the installation and open **Settings** → **Operator** → **Providers** → **Connect** once. |
| A purchase is **under review**  | The outcome is still open. The amount stays reserved for at most 24 hours and is then settled by the actual result. Do not order again until then.                                     |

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

Either side can disconnect at any time, in the installation under **Settings → Operator → Providers → Connect** and at Crawl Foundry under **Connected installations**. Purchases already in progress are still settled. Your balance stays at Crawl Foundry.

If you later connect the same installation to the same organization again, your previous purchase receipts remain available. You need to [set up visitor measurement again](#measure-visitors-with-connect).
