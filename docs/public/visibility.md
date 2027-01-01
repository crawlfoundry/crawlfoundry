# AI visibility

[Google questions in keyword research](keyword-discovery.md#find-questions) show searches on Google. AI searches are queries a model uses when answering.

AI visibility shows whether ChatGPT, Gemini, Google and other assistants mention your brand and link to your website. You enter the questions of your customers once and measure them whenever you want or on a schedule. All assistants count together, and one click shows a single one. Questions, answers recorded by hand and reports work without a provider.

## Google AI answers

In **AI visibility → Overview**, connect Google Search Console for this website. The card shows the clicks and impressions Google attributes to generative AI in web search. Both are already included in Search Console totals. Google supplies neither a position nor a separate figure for each AI feature.

The trend covers the latest 28 final days, usually ending three days ago in Pacific time. Changes compare the preceding 28 days. The first import reaches back to May 18, 2026, within the history Google still provides. A successful empty result counts as zero. A gap in the trend means a daily value is missing. A dash means a measurement or comparison is missing. Some properties do not yet have these figures.

Pages are ordered by impressions among the rows Google returned. The list may be incomplete. You can also see these figures on page details in Site Audit and Content. For completed changes, Action Center compares the selected pages before and after the change when both periods are available. This cannot establish what caused a change.

## Find questions

Under **AI visibility → Questions → Find** you look for questions people ask about your topic.

1. Enter a topic. Free questions appear at once: suggestions from Google and what you collected already.
2. Choose what to add. Every tile names its maximum price. **Google questions** brings questions with searches per month, **Search numbers** adds the numbers of the others, **AI searches** shows what AI assistants search for, and **AI answers** brings questions Google and ChatGPT have already answered. Nothing is bought before you confirm in the window.
3. Questions with demand come first. Almost identical questions stand together, **+3 similar** unfolds them. Each keeps its own number. **No figures yet**, **Few searches** and **Probably unrelated** stand folded below.
4. Select questions and choose **Watch**, **Save to list**, **Plan content** or **Copy**. A check mark shows what you watch or saved already.

Monthly searches count searches on Google. Once you add AI answers, **AI requests** shows how often people are estimated to ask an AI the question. On a phone, both figures appear side by side below the question. A dash (–) means the figure is missing. Open the details to see whether an answer cites your website. Searches, AI requests and citations are never added together.

If there is no access to AI data or your country is not covered, the **AI answers** tile names the reason and the next step. If another search is already fetching the same questions, you buy nothing and can open that check.

If a schedule measures your watched questions, **Watch** shows what a run then costs at most. If its limit does not cover everything you selected, none of them is added. You see how many still fit and can open the schedule.

Every search keeps its number and stands under **Earlier searches**. Opening it again is free. It is the same run as in [keyword research](keyword-discovery.md). If a search finds nothing, you see where it looked, what it cost and a broader term to continue with.

## Questions and keywords

A question is a keyword too. In the **Watched** list, **Save to list** puts selected questions into your keyword database for free. In the keyword database the **Questions** filter shows questions only, and **Watch in AI visibility** takes up to 200 at once. This starts no measurement. Afterwards you see which schedule includes them in its next run and what a run costs at most. What was left out stands there with its reason.

The same works through [MCP and the API for keywords](mcp-keywords.md) and for [AI visibility](mcp-ai-visibility.md). Questions longer than 180 characters stay in AI visibility. Searches, estimated AI requests and citations remain separate.

With read access to both areas, the details identify the matching record. Text, country and language must match. Capitalization and trailing question marks are ignored.

## Measure a question

Autocomplete offers free ideas without search volume. A topic check can deliver up to 100 questions with the platform, estimated monthly searches and sources. Check the maximum price before confirming. You can reopen saved checks without buying again.

You can also [track several questions from the AI checker](tools.md) at once. In the Prompt Explorer, saving a question keeps its answers open. If a paid schedule cannot cover another question, adjust its limit or pause a tracked question first.

1. Open **AI visibility**. Without questions it shows a field to type into. Enter what your customers ask an AI, one question per line. Brand, market and language are filled in, **Change** adjusts them.
2. The assistants are already chosen. One click adds or removes one. The choice also applies to the next measurements.
3. **Measure** names the maximum price on the button. Hover over it to see the price per assistant, who pays and the amount available. This one click saves the questions and measures them. You never pay more than this amount, and only for what arrives.
4. The answers appear on the same page as soon as they are there. You can stop the measurement.

Add more questions with the plus sign, also without measuring them right away. **Measure now** opens a window for all tracked questions. There you choose which AI answers and see the usual price of each. Only the button with the maximum price starts the measurement. If one AI can cost far more than the others, the maximum without it stands beside the button. In the list you measure single ones or a selection. A website holds up to 200 tracked questions. A paused question is not measured and keeps its answers.

If a measurement does not start, for example because the balance is too low or the price has risen, the reason stands there with the next step. Nothing was ordered then.

Answers through the interface of a provider can differ from those in its app.

## Read the results

The timeline marks changes to questions, assistants and models. Related questions on Google appear with the answer and do not count as searches by an assistant.

- **Overview**: In how many answers you are mentioned and linked, your best rank, the trend against your competitors, wins and losses, topics and sources. Select an assistant to see only its results.
- **Questions**: Every question with its result per assistant. A click opens the answer beside it in its own words, with brands highlighted, sources, searches and history. The list stays, and after closing it has its whole width again.
- **Topics** and **Sources**: see below.

Where an answer is missing, the reason stands there. **Try again** asks only for the missing ones, with a maximum price of their own.

## Try a question

**Tools → Prompt explorer** asks a question without tracking it.

1. Enter your question. Website, brand, market and language are filled in and can be changed. Ideas from the keywords of the website stand below the form.
2. Choose the AI systems. Claude costs the most and is not chosen in advance.
3. **Ask** shows every part with its maximum price and who pays. Nothing is bought before you confirm. The same question opens for free for 7 days.
4. The result shows who is named, in which order and which websites the answers rely on.
5. **Add to AI visibility** takes over the question with brand, market and language, so you can measure it again.

The prompt explorer uses the same [checks](tools.md) as the other tools and needs the access to SEO data.

**Your models** next to **Assistants** asks the models this website reaches by itself: through your balance at Crawl Foundry, an own provider account or a [local model](#api-and-local-model). They belong to a website, so choose one first. Models that cost nothing are chosen in advance, otherwise the cheapest one. Above the tiles you see who pays, on the button the maximum price. A paid question is only sent after you confirm it, a free one right away. Both are separate purchases and never mixed. If a model does not answer, **Ask again** sends the question only to that one. The answers stay below the form as **Questions to single models**, together with those from the previous explorer.

If you open a question while models are answering, the answers appear automatically even if newer questions arrive. You can track the same question for different brands.

## Measure all questions on a schedule

Changing the time preserves all selected weekdays or the saved day of the month.

One schedule per website covers all tracked questions and all chosen assistants. Only people who manage the website can create, change or pause it. Measuring by hand also works with the right to edit.

1. In **AI visibility**, open **Measurements and schedule**, then **Schedule** and **Set up schedule**.
2. Choose questions, assistants and a daily, weekly or monthly date in three short steps. The measurement starts within one hour after the chosen time.
3. Choose when the schedule ends. Twelve months are suggested.
4. Confirm the maximum per measurement, per month and in total until the end. That is the only approval. It never costs more. Delivered answers are charged, and with the apps also an ordered answer without a text.

You can extend it at any time. You then see the new maximum and approve it again. Only a schedule whose answers are all free can run without an end.

New tracked questions join by themselves while they fit the confirmed maximum. The others wait until you raise it with **Adjust limit**. The symbol for the schedule then turns into a warning on every tab. If the price list of the balance changes, no measurement starts until you confirm the schedule again.

**Measurements and schedule** shows every measurement with its cost and, for each assistant, how many answers arrived and why others are missing. Each one is also an entry in the job list. A question is asked again up to three times if the provider certainly did not charge it. After six hours the measurement ends with what it has. You can then ask for the missing answers again.

If answers from a provider are not on sale on a date, the measurement asks the others and reserves money only for them. If none are on sale, no measurement starts and nothing is charged. The schedule stays and measures everything again as soon as all answers are back on sale, without a new approval.

Schedules for single questions from before continue until you end them one by one under **Schedule** or approve the shared schedule. New ones can no longer be created.

## Answers from the apps

You can also ask the apps of ChatGPT and Gemini. You then see what people read there, not what a model says through its interface. Choose them among the assistants. They are only chosen in advance when there are no others, and an existing schedule does not get them by itself.

- The questions are ordered together and the answers arrive later, usually within one hour. Answers you measure by hand or ask for again are ordered right away and therefore cost twice as much as in the schedule.
- **Ordered** in a measurement means that a question is on its way. **Waiting** means that it was not sent yet and costs nothing so far. Waiting questions end after six hours.
- After twelve hours an ordered question counts as **Unresolved**. It is never ordered twice. The maximum stays reserved for at most 24 hours after sending. A late answer is still accepted, for up to 30 days.
- A valid answer without text is charged once. Confirming the same order again costs nothing. Asking the question again starts a new purchase. An unreadable answer costs no balance. If you use your own account, the supplier may still charge you.
- The Gemini app is not confirmed for German yet and cannot be chosen while a tracked question is in German.
- If another account would order the answers, they rest until you confirm the schedule again. The other providers go on.

On your own installation, you can also buy app answers through [Connect](connect.md) if enabled for your connection. The apps are unavailable in Prompt Explorer.

## Pages AI cites

When you enter a link by hand, `https://garten.example` points to the homepage, just like `https://garten.example/`. This also applies to older entries.

When Google identifies only the website, it counts as a source with an unknown page. Older measurements may show fewer sources. Affected comparisons across this change show no gain or loss.

**AI visibility → Sources** lists the pages and websites that the answers of the last measurement link to. You see how many answers link to you, to your competitors and to others, and how that develops.

- One answer counts once for each address, however many links it holds. **Only read** shows sources an assistant opened but did not link in the answer.
- Click an address to see the questions and assistants behind it beside the list.
- All assistants count together. The choice shows a single one.
- Competitors are shown separately once you have entered them. Turn a website under **Others** into one with **As competitor** in its details. It counts in every measurement at once and also joins the competitor analysis. You can take over confirmed domains from there in the overview.

## Compare topics

**AI visibility → Topics** groups questions about the same subject. For each topic you see the share of answers that mention you, its change, its trend and who is in the lead there. Select a topic to compare your results with competitors now and over time.

**Monthly searches** adds up the search volumes of the keywords in your keyword database that carry the same topic or read exactly like a question. Without such a keyword it says "not known". This view buys nothing.

A target marks where work pays off: your share is at least a fifth below your average, and the topic has at least as many answers or searches as an average topic.

The star marks topics that matter to you, for example a small topic with a lot of revenue. You can sort by it and filter with **Only important**. Share and target do not change with it. Renaming keeps the star. If you merge topics and one of them is important, so is the merged one.

Rename a topic right in the table. Select several to merge them or to remove the topic. Questions and answers stay, and you can undo the change right afterwards. **Brand** in the overview holds how answers write your name and those of your competitors. Counting again is free.

## Export

**Export** saves pages and websites on the tab Sources and answers on the tab Questions as CSV, answers also as JSON. A request without an answer stands there with its reason and never counts as "not mentioned". Some providers do not allow their answers to be passed on, for example Google and the apps. If the selection contains one, no file is created. Choose another assistant then.

Choose **This page** to export answers only for the questions on the current page. The filters in the question list apply to this selection.

## In the overview

**Overview → AI visibility** answers two questions for the chosen period.

- **Do AI assistants mention you?** A sample from your tracked questions. You see how many answers mention or link to you, how large your share of all mentions of your brand and your competitors is, and which websites they cite. Questions that name your brand do not count towards the share. A competitor needs a brand name, because its domain rarely appears in a sentence.
- **Do visitors come from AI?** Visits for which your visitor source reports an AI service as the origin. The number is a lower bound, because many apps send no origin. Clicks from Google AI Overviews count as normal Google searches. The daily fetch of the visitor source also stores the last 30 days. Other periods load when someone who may manage the website opens them.

The trend has one point for each measurement. A measurement is a run of the schedule, or a run by hand over all of its questions and assistants. Repeated and single answers complete the last measurement before them if the question and the assistant belonged to it. Otherwise they only count in the figures of the period. Before the first measurement, one point stands for one day.

## Supported models

The first permitted model answers. The table shows the built-in choices. The [weekly list](providers.md#models-for-ai-visibility) adds models with a reliable price ceiling. Perplexity uses OpenRouter. With both accounts connected, a newly listed direct Claude model uses your Anthropic account.

The maximum covers the most expensive price tier and search fees. Each request uses the provider and tariff on its receipt. A schedule can use a different endpoint if the model and data retention stay the same. Equal or lower maximum prices need no new approval. The run reserves only what it needs within your confirmed limits per answer, per run, per calendar month and overall. A higher maximum per answer or a change of model or retention pauses the schedule. You can review and confirm the new maximum. Older single plans through OpenRouter also continue with the same account and model within the approved price.

When a price is more than 14 days old, Crawl Foundry checks public prices once per provider for all schedules due together. If that fails, models with a fixed fallback price can still run within your limits. Without a valid price, the run stops before any charge and tries again automatically at the next check.

| Provider      | Models                                                                           | Web search                         |
| ------------- | -------------------------------------------------------------------------------- | ---------------------------------- |
| OpenAI        | `gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`                                     | One search per answer              |
| Google Gemini | `gemini-2.5-flash-lite`                                                          | Yes                                |
| Google Gemini | `gemini-3.8-flash`                                                               | No                                 |
| Anthropic     | `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-sonnet-5-5`, `claude-opus-5-5`   | Up to three searches               |
| Perplexity    | `perplexity/hydra-1-flash`                                                       | No                                 |
| OpenRouter    | `openai/gpt-6-luna`, `openai/gpt-5.2`, `openai/gpt-5-mini`, `openai/gpt-4o-mini` | One search with up to five results |
| OpenRouter    | `anthropic/claude-haiku-5.5`, shown as Claude                                    | One search with up to five results |
| OpenRouter    | `perplexity/sonar`, shown as Perplexity                                          | One search per answer              |
| Google Search | AI Overview and AI Mode                                                          | Part of the result                 |
| Apps          | ChatGPT and Gemini as people use them, not in the prompt explorer                | The app decides                    |

Anthropic stores input to `claude-opus-5-6` for 30 days. The default is `claude-sonnet-5-6`.

If you want a model without web search, the operator [switches it off in the profile](providers.md#web-search-for-ai-answers). A model may also answer without searching although search is on.

The maximum can be far above the estimate, because it covers every search and every internal step of the model. Google AI costs money even if Google shows no AI answer. If you use OpenRouter, switch off provider keys of your own, mandatory plugins and paid presets there. The connection test cannot see them.

## If an answer is missing

If a provider refuses a request, the reason stands in place of the answer. Nothing is charged for it.

- If the provider account is out of credit, ask the operator to top it up. If the cause is unclear, check the spending limit too.
- If access is denied, ask the operator to check the key and billing.
- If the provider declines without a reason, check credit and limits before trying again later.

For the first three reasons the operator gets at most one email per provider, reason and day. This needs [email delivery](installation.md#email-delivery).

A request that was never sent releases its amount. If it is unclear whether a request arrived, the maximum stays reserved for at most 24 hours after sending in a run and the same question is blocked for this provider, market and language. It is never sent twice. A late answer is still accepted. For Google AI, **Look up** looks for the original order.

Only amounts reported by the provider count as proven in the [invoice check](invoice-check.md). Amounts calculated from tokens remain estimates.

## API and local model

`POST /api/v1/workspaces/{workspace}/documents/visibility-runs` with `action` `quote` returns a price, `explorer-quote` one for a single question to several connected models. Send the quote back unchanged to confirm it. After a broken connection, repeat the same confirmation.

Operators can use a model on the same machine free of charge. `CF_VISIBILITY_LOCAL` contains the following JSON, the server must accept `POST http://127.0.0.1:PORT/v1/chat/completions`.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```

## All assistants

Choose default assistants per website. Without a choice up to three assistants are selected that answer at once. The apps are only among them when there are no others, because they cost extra. Schedules keep their own selection. Save new questions alone or measure them immediately at the displayed maximum. If the price rises, confirm the new amount before anything starts. If the run does not start, for example because a limit is reached, the questions are not saved either.

A measurement is a run of the schedule, or a run of your own that asks everything the schedule asked last. Without a schedule it is a run with all watched questions. When you ask only a part again later, the new answers replace the old ones in that measurement. A new question counts from the next whole measurement on. Before the first one every day is a measurement, in the time zone of your organization. The course shows up to 30 measurements and names whether questions or assistants changed.

In each measurement one answer counts for every question and assistant, whatever its origin. A request without an answer is a gap and never a missing mention. You see how many answers there are for how many requests. For each brand we divide the answers that mention it and the answers that link to it by all answers of the measurement. Without answers there is no percentage.

The answer highlights the spellings that count. Web addresses and words cut short at the end do not count as mentions. Exclusions also apply to the question, even when they overlap. Answers without visible text do not affect your share.

The rank is the order in which an answer names the stored brands. If you entered the rank of an answer yourself, that one counts. As long as no competitor with a name is stored, there is no rank.

Changes, wins and losses refer to one single earlier measurement, the latest one that shares at least 90 percent of the questions and assistants. Only these shared questions are compared. A question with a new wording is a new question. Without such a measurement no change is shown. A new mention, a better rank or a new link is a win, the reverse a loss. Each answer counts once, the mention before the rank and the rank before the link.

Sources show the pages and websites behind the answers of the last measurement. Each answer counts once per page and once per website, as linked when it links there, otherwise as read. A subdomain belongs to the stored website above it. The competition module identifies competitors. For every source you see the questions and answers behind it and its course. Reading is free.

Topics show the share of answers that name your brand, its change and the brand named most often.

During a measurement every answer appears as soon as it is there, even while others are missing. Every open request says whether it waits, is on its way or why it brought no answer. The shares only change once the measurement is finished. Only in the very first one do they grow with every answer.

## Questions about a topic

A topic check can add questions from stored AI answers to a [research run](keyword-discovery.md). Sources give the domain and its position. Deleting the check removes its figures and citations. Keywords you saved remain available.

**AI requests, estimated** uses similar questions on Google to estimate demand for ChatGPT. It does not count ChatGPT requests. The month dates the estimate. A missing value stays unknown. A measured zero appears as 0.

Use **Compare a question** on a question to open the [content comparison](content.md#compare-a-question). It shows who answers it and what is missing on your page.
