---
name: crawlfoundry-ai-visibility
description: Shows how often AI assistants such as ChatGPT, Gemini, Perplexity and Claude name and link the brand, why competitors are named instead and what to change. Reads stored answers in Crawl Foundry, finds the sources behind them and turns gaps into tasks. Use for "are we mentioned in ChatGPT", "AI visibility", "why does the AI recommend our competitor", "which sources do AI answers use", "Werden wir in ChatGPT genannt", "KI-Sichtbarkeit" or "Warum empfiehlt die KI unsere Konkurrenz".
---

# Be named by AI assistants

One answer is chance. Look at many answers over time before you call something a gain or a loss.

## Before you start

1. `ai_visibility_get` with view `summary` shows mentions, links, course and top sources, and view
   `brand` which spellings count as a mention. A missing spelling makes a brand look invisible.
2. `ai_prompts_list` shows the questions that are watched. They should be questions of customers who
   do not know the brand yet.
3. What is proven about AI search and what is not is in `seo_knowledge`, view `skill`,
   `seo-ai-search`.

## Steps

1. **Questions.** If fewer than about ten fit the offer, propose more. `ai_prompts_list` with view
   `suggestions` and `research_get` with view `questions` give ideas, `ai_visibility_save` with
   action `prompt_add` or `prompt_bulk` stores them.
2. **Gaps.** `ai_visibility_get` with view `results` and `gap` shows questions where nobody names the
   brand. `share_of_voice` shows against whom. `topics` shows in which subject: start where
   `worthWorkFor` is filled, because the share is weak there and the topic has many answers or
   searches. A null in `searchesPerMonth` means unknown, not zero. Where the client marked topics as
   `important`, look at those first. The mark changes no figure.
3. **Read answers.** `ai_answers` with view `list`, then view `answer` for two or three of them. Note who
   is recommended and with which reasons. What an assistant says about the client can be wrong.
   Check it against `project_context`.
4. **Sources.** `ai_answers` with view `cited_pages` shows what the answers rely on. With owner `rival` it
   shows pages of competitors worth beating, with owner `own` what works already.
5. **Reason.** Decide per gap: no own page answers the question, the page exists but does not say
   it clearly, or the sources are pages of others where the client is missing.
6. **Tasks.** `actions_save` with action `create`, one per question or source, with the answer as
   evidence. For an own page go on with the guide `crawlfoundry-page-update`.
7. **Visits.** `visitors` with view `ai` shows how many people come from AI services. It is a lower
   bound.

## Costs

Everything stored is free, and saving questions as well. Asking the assistants again costs money
per question and assistant. Usually a paid schedule does it, and `runs_get` with view `list` shows
its runs. If there is no newer answer, say how old the last one is. Where a tool ending in
`_preview` offers a new round, name the amount before `purchases_confirm`.

## Ask a person

- Which brand names, products and competitors count.
- An assistant says something wrong or harmful about the client.
- Statements on other websites should change. A person has to talk to them.

## Hand over

In how many of the watched questions the brand is named and linked, compared with the period
before. Then the three most valuable gaps with question, who is named instead, the source behind it
and the next step. Quote answers briefly and with assistant and day.
