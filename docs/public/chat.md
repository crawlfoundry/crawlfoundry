# Search and website chat

Search is free and works without AI. **Chat is off by default.**
It only reads data. It buys nothing and makes no changes to your website or its data.
Paying for Cloud chat from your balance requires a separate agreement for chat, an open sales channel and a monthly operator limit. Chat is unavailable through Connect.

## Search

Open a website. Select **Search** at the top. You can also press **Ctrl K** or **⌘ K** on a Mac.
The first character brings up areas and websites you can access.
You can search by domain, website name or organization.
Everyday words work in German and English. **Title too long** opens the matching site audit finding, **invoice** your invoices and **password** your account security.
You also reach the tabs of an area and the settings you may open.

**Ask AI** always comes first and takes your text along. While chat is off, the same entry leads to the switch or tells you who can turn it on.
If you don’t want to use AI yourself, [hide it in your account](account.md#hide-ai-features). The entry then disappears for you only.
If nothing matches, research your text as a keyword or open the domain you typed.

Type at least two characters to search the open website too.
It finds saved keywords, crawled pages by address or title, tasks and reports.
Try a task number such as `#42` or part of a report title.
You see up to nine matches from areas you can read.

Use **↑** and **↓** to choose a match. **Enter** opens it. **Esc** closes the list.
**Show all matches** opens a bar on the right with up to 80,000 matches per kind. Narrow your search if there are more. It stays open while you move between pages.

## Recent

Leave the field empty. **Recent** shows up to four results you opened through search.
These can be keywords, pages, tasks or reports. Typing adds nothing to your history.
Your list holds up to 20 results per website for 90 days after you last opened each one.

Choose an entry and press **Delete** or click the cross beside it.
**Clear history** removes your entire list for this website. Your chats stay intact.

## Enable chat

The quickest way is the search. As the owner or an admin, choose **Ask AI** and then **Turn on**. Your question continues right away, you still see the price first.
The operator can also connect a model there. The settings offer every choice:

For local models and OpenRouter, set the self-hosted installation to use its own provider accounts.

1. If you self-host, the operator can connect a ChatGPT plan. Local models and OpenRouter accounts are available under **Providers**.
2. As the owner or an admin, open **Modules** in the organization settings. **Questions about your websites** appears at the bottom once a model is available.
3. Choose a model for **Fast** and one for **Thorough**. You can use the same model for both. Set the spending limits and how long to keep conversations.
4. Turn on **Allow questions**. This applies to every website of the organization.

To ask questions, sign in with at least **Edit** access to the website.
Connected programs cannot ask questions or read your conversations.

## Who pays for chat and writing?

Connect your own AI where you need it: above the field for your question, beside a text or under **My account**. The line above your question shows who answers. Click it to see the state, what helps and how to disconnect. Connect Claude on your computer, then ask on your phone too.

Choose your ChatGPT plan, the [Claude starter](claude-starter.md) or your personal Gemini key. Your choice applies to website questions, company descriptions and suggested replies to reviews. Without a saved choice, the most recently connected option applies. If it is unavailable, the request stops. For a single request you can explicitly choose your balance where available. **Ask from balance** only appears where this is possible. You see the price first and confirm it. Your question stays in the field until then.

Both subscriptions use your plan allowance. **Google bills you directly** for Gemini use. The preview shows the model, number of requests and maximum in US dollars. Crawl Foundry takes nothing from your balance for these three options. One chat question can make up to eight requests. A text needs one. Check your Google budget before confirming.

Use a Gemini API key of your own. Crawl Foundry checks the available models with Google, stores your key encrypted and never displays it again. Only you can use it. You can choose a supported model or leave the choice to the connection check. The limit is 100 requests per day. Disconnect to remove the stored key. Revoke it at Google to stop its use elsewhere.

### When a model price changes

The preview uses the current price, including any discount. If a discount ends and the provider rejects the agreed maximum without charging, Crawl Foundry checks the price list immediately. With Connect, the operator checks it. These extra checks run at most once every ten minutes per installation.

If the price has risen, the message says **The price of this model has changed. Nothing was charged.** This applies to the rejected request. Earlier completed steps keep their own charges. Check the next preview before you confirm. Crawl Foundry never resends your request at a higher price. A large increase can temporarily block the model.

## Your ChatGPT plan

This preview is for installation operators who have sole control of the computer. Open Crawl Foundry at `http://127.0.0.1` with your installation’s port. This connection is unavailable in Cloud or at a public address.

Only the operator can connect or disconnect the plan. This works without organization membership. Working on a website still requires access to it.

Sign in with OpenAI and allow access to your plan. This opens in a new tab, so your draft stays. Only you can use the connection for questions, company descriptions and drafts of replies to reviews. Company descriptions wait for a click. This connection excludes agent tasks.

The daily limit is 100 requests to ChatGPT. One question can use up to eight requests. Answers stop after 90 seconds. Interrupted answers may still count toward your plan. We discard incomplete company descriptions and review drafts.

- If you run out of usage, check your allowance in [ChatGPT](https://chatgpt.com/). Check the connection again when you have usage available.
- If your sign-in has expired, reconnect. If your account is ineligible, check your plan in ChatGPT.
- Disconnecting removes local access. If OpenAI does not confirm revocation, remove access in ChatGPT settings too.

## Ask a question

Type your question into the search field at the top and press **Enter**. The answer appears in the bar to the right of the page.
The bar includes the view you have open. Clear the check box if your question has nothing to do with it.

- **Conversations** lists yours about this website. You can open and delete them.
- **New conversation** starts another one.
- **Open as a page** gives a long conversation more room and its own address. **Move to side bar** takes you back.
- Use the thumbs to say whether an answer helped. After a thumbs down you can choose a reason.

The answer continues if you close the bar or reload the page.
Opening the conversation list keeps your draft. Choosing a different conversation clears it.
Retrying a question keeps the next question you started typing.
If you go back from a price, any question already sent in another tab stays in the conversation.

### Pay from your Cloud balance

Before your first question, check the price, exchange rate and maximum. Confirm once for the conversation.
If the balance is too low, top up in the same place and continue with your question.
Your organization reserves up to **€1 per conversation** and can spend up to **€20 per month** on chat. Lower limits still apply.
You can use up to €2 of welcome credit per person each day until the first top-up of at least €10.

After 30 minutes of inactivity the conversation closes. Start a new one to ask another question.
We add the verified US dollar amounts, apply the agreed exchange rate and 50% markup, then round up once to the next cent.
You never pay more than you confirmed. If a receipt is missing, the reservation can remain for up to 24 hours after the request.
You pay nothing for calls still unresolved then. Verified calls still count. The unused balance is returned.

### Local model with Ollama

As the operator, open **Providers** and then **Local model**. Enter the address, port and model name, for example `127.0.0.1` and `11434`.
Use `127.0.0.1` or a private IPv4 address on your network and a port from 1024 to 65535.
The connection is unencrypted. Use a trusted network.

The model must stream answers and support tool calls.
Ollama must report a context window of at least 108,191 tokens for the loaded model.
Crawl Foundry checks the tool call and context window before saving.
If the connection changes, save the organization’s model choices again.
Local questions carry no model fee.

### Your own OpenRouter account

Only the installation operator can ask questions through OpenRouter. You must also own the organization.
Set up [OpenRouter under Providers](providers.md#add-an-account). Verify the account and set a monthly limit.
The website must have agents enabled in Crawl Foundry. The organization’s wallet must be unused.

OpenRouter receives the question and the data released for the answer. You pay OpenRouter directly.
Before each question, check the price in euros, maximum charge and remaining budget. Hover over or tap a price to see the dollar amount and exchange rate.
The ceilings are **€1 per conversation** and **€20 per month for the organization**.
You can lower both. Tighter limits on individual questions, the website and the account still apply.
Agents and chat share the website’s monthly limit.

## Check a figure

The model uses your question and up to four earlier questions from the same conversation.
It can look up saved website data such as backlinks, local rankings or sections of reports.
It can use purchased figures only if the supplier allows both chat and MCP.

The number behind a figure is its source. Click it to open the page with that figure. **Sources** below the answer lists every area it read.
A display reads its figures again when you open it, with your current permissions. They can be newer than the text beside them.

Try asking “How many domains link to my website?”
Open the backlink overview. Check that the date and filters match the source.
Compare **Referring domains** with the answer. One domain can have several links.
If the source is missing, use the figure in the overview.

Chat can suggest tasks and purchases. Saying “yes” in chat authorizes nothing.
**Create task** adds the task to the Action Center with your permissions. **See price** opens the usual purchase window with the suggested selection.
For filtered rankings, check how many positions the suggestion covers and the maximum price before you confirm.

## Stop and delete

Only one question can run at a time in each conversation. It has up to 90 seconds.
Each question allows up to eight rounds with up to four tool calls per round.
You can stop a question while it waits or while the model answers. Closing the window does not stop it.
OpenRouter may still charge for a response you requested before stopping.

Only you can open your conversations. Deleting one immediately removes its questions and answers. Billing records remain without the conversation text.

Crawl Foundry automatically deletes conversations 90 days after the last question.
Your organization can also choose 30 or 365 days. Changes apply to existing conversations too.
A longer period cannot restore deleted conversations. Your [personal extract](account.md#your-personal-extract) includes chats you can still access.

For a [content comparison](content.md#compare-a-question), chat reads questions, status and evidence. You approve the price on the page yourself.

## Personal AI API

Use the signed-in browser session. Send the session and website access revision with `GET /api/v1/workspaces/:workspaceId/ai-payer`. The response belongs to the current person on that website. Refresh it after each change.

- `preferred` is the saved choice or `null` for the latest connection. `models` lists supported Gemini models. Google confirms availability when you connect.
- `ways` has one entry for each of `chatgpt_plan`, `claude_computer` and `gemini_key`. Each has `way`, `connected`, `model`, `state` (ready, disconnected or unavailable), `reason` and `next` (connect, select, use, start, wait, reconnect, check or none).
- `chat` and `text` each report `way`, `provider`, `ready` and `reason`. The reason is null when ready. An offline starter can accept a waiting text while chat is unavailable. Other payers are `local`, `own_key`, `connect` and `wallet`. A true top-level `wallet` means you can request a separate chat price. The quote checks the selected tier and budget.
- Send `{way}` to `POST /api/v1/account/ai-payer`, including null to clear a choice. Send `{key, model?}` to `POST /api/v1/account/gemini/connect` or `{}` to `POST /api/v1/account/gemini/disconnect`. Each returns only `{ok:true}` on success.

Copy the quoted `way` and `stamp` for personal chat or `way` and `planStamp` for writing. The `google` field states the separate invoice limit even when `maximumCents` is zero. To use the balance once, send `payWith: "wallet"` in both the quote and the confirmed order. For review replies, request this quote with `POST /api/v1/workspaces/:workspaceId/evaluations/reviews/:reviewId/answer/quote`. Recent starter failures appear in `failures` on `GET /api/v1/account/starter`.
