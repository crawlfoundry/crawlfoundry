# Check any domain

Under **Tools** you check any domain, brand or question without adding a website first. An organization pays for the check and keeps the result.

| Tool                | Answers                                                                |
| ------------------- | ---------------------------------------------------------------------- |
| **Backlink check**  | Who links to the domain, with which text and to which page             |
| **AI checker**      | Which stored AI answers on a topic mention or cite the domain          |
| **Brand check**     | What AI systems say about a brand and whether your facts are correct   |
| **Prompt explorer** | How AI systems or your own models answer a question and whom they name |

## Run a check

1. Enter a domain, brand or question. Market and language are suggested from the domain and can be changed.
2. Choose the scope. The dialog lists every part with its maximum price, who pays and what is reused for free.
3. Confirm. Nothing is bought before that.

You can leave the page while the check is running. If it ends early, the parts that arrived stay and only they are charged. With the operator's own [provider account](providers.md) the provider charges directly, and the check counts against the limit of that account together with all other requests.

A result that is still current opens for free: links and live answers for 7 days, stored AI answers for 30 days. Lost links are a part of their own. Without it the result says that they were not checked.

The AI checker charges once for a valid search even when it finds no answers. You can reopen that result for free for 30 days. If the results are unreadable or the provider reports matches but sends none, the reserved credit is released. Credit stays reserved while the outcome is pending.

The brand check shows “No wallet charge” for a missing answer only after settlement from your wallet. If the provider bills you directly, check its invoice.

You can read answers without sources in the AI checker. When reach is unknown, rank follows mention count, with equal counts sharing a rank. The brand check shows who mentioned your brand and whether the question already named it.

You can open a matching check for free while it runs. If someone starts it after you get a price, confirming your offer opens it for free even if it has already finished. If the running check covers fewer parts or rows, wait for it to finish and then extend it. **Check again anyway** asks for a separate price and confirmation. A closed sale is explained in the offer.

For a website prompt, the website sets the domain. Enter a different brand name if needed. To check a different domain, choose **No website**. After a partial delivery the prompt explorer selects only missing systems for a separate check. A new brand check asks all selected systems again. Web sentiment stays current for 30 days, but cannot extend the seven days for live answers.

The AI checker lists Google and ChatGPT citations separately for answers with sources. Only Google searches contribute to search reach. The result also reports answers without sources and skipped entries.

### Discovered questions

In **Prompt explorer**, select an earlier topic check under **Discovered questions**. Choose a website for its checks or remove it for organization checks. The AI checker shows the same list. Reading and filtering stored answers is free.

Each answer shows whether it mentions your brand with a link, without a link or not at all. The check uses the website’s current spellings and exclusions. If no spellings are set, it uses the most frequent brand in your saved questions. An independent check needs exactly one accessible website matching the domain in the organization and, if specified, the client.

A link alone does not count as a mention. Missing text or a possible mention beyond a shortened answer gives **Still unknown** with a reason. Without sources, a mention can be confirmed while the link stays unknown. The competitor list shows the domains of watched brands named in the stored text. A word cut off at the end does not count as a mention.

Filter by brand status and competitor and export the selection. REST (`GET /ai-checks/{check}/questions` and `/export`) and MCP (`ai_checks_get`, `questions` and `export`) accept `brandStatus` (`with_link`, `without_link`, `not_mentioned`, `unknown`) and `competitor` (domain). `mentioned` describes the text, `cited` the sources and `brandReason` explains an unknown result.

The bars compare questions within each platform. Google shows monthly searches and ChatGPT shows estimated requests. A missing value stays unknown.

Select the questions you want to track, including any without sources. Choose a website you can edit in the same organization and confirm the count, for example with **Track 3 questions**. The dialog keeps the market and language of the check. A question listed on both platforms appears once. **Only save** adds the questions without starting a measurement. An active schedule may include them in its next run.

## Read and extend a backlink check

The date is that of the oldest part. For seven days you can reopen a check for free, even after adding it to a website or when a new month starts. During that time, **Load more** extends only lists you already selected and keeps the order of the first page. After seven days, choose **Check again** to see a new price.

Links are ordered by strength and domains by link count. Paid lists remain available if the summary is missing. Strength counts only rated domains. A missing rank is unknown. A domain can pass link value even if some links do not. The share uses domains with known link attributes. The summary alone provides a lower bound. Export becomes available once all pages have loaded. Retry a failed load first.

**Single links** switches from the domains to every loaded link. Select one to read its page title and the words around the link, and to see where it stands on the page and whether its target still answers. Older checks may lack some of it.

Bulk checks match exact page addresses first. A shortened address is used only when it identifies a single target. Ambiguous values remain unknown.

## Evaluate your own AI answers for free

The AI checker shows the number of answers without sources once beside the questions. If no answer cites a source, you can still expand the answers.

Below the **Brand check** you find **From your AI answers**. Choose a website and a brand. You see how often each AI model mentions the brand in the saved answers and can open the evidence. This costs nothing and asks no new question. Below the **AI checker** the same answers show how often they link to the domain of the website or to another one. Both sections appear once you may see the AI visibility of a website.

## Find and take over results

**Earlier checks** lists what was bought. If you have access to every website of the organization, you see all checks, otherwise your own. Clients see none. The single rows stay for 183 days, the figures in the list for 36 months.

You need edit rights to buy a check. The organization does not need a website. You can stop your own check while it is running. Managers can delete one. The receipt remains and nothing is refunded.

You can take a checked domain over into a website of the organization. The link lists move with it for free and stay readable there, even if you delete the check later. Fetching new data there later costs again, and you see the price first. A long list shows its first 10,000 rows. The export contains all of them. Lost links stay with the check. If a part cannot be taken over, you see which one and why.

Checks also work through Connect. You see the maximum price first.

## Checks over REST and MCP

Choose an authorized website first. Its permissions, limits and spending mandate apply even when checking another domain. The REST paths below start with `/api/v1/sites/{siteId}`.

| Task                             | REST                                  | MCP                                         |
| -------------------------------- | ------------------------------------- | ------------------------------------------- |
| AI rates and payer               | `GET /ai/tools/terms?checkKind=brand` | `ai_visibility_get` with `view=check_terms` |
| Link rates and payer             | `GET /domain-checks/rates/current`    | `backlinks_get` with `view=check_terms`     |
| Check a brand, topic or question | `POST /ai/tools/preview`              | `ai_preview` with `action=tool`             |
| Check links or extend a list     | `POST /domain-checks/previews`        | `backlinks_preview` with `action=check`     |

Use `mentions` for the AI checker with a domain, topic and up to 100 rows. The brand check takes four questions, up to twelve facts, the assistants to ask and an optional web sentiment check. Use `prompt` to compare answers to a single question. For `brand` and `prompt` you can set the domain to `null`.

This request previews one question. For MCP add `action` with the value `tool`.

```json
{
  "market": "US",
  "language": "en",
  "target": {
    "kind": "prompt",
    "domain": null,
    "brand": "Garden",
    "question": "Which nursery delivers roses?",
    "engines": ["chatgpt"]
  }
}
```

For link checks, set per-list row counts in `modules` and omit top-level `parts` and `rows`. For the words before and after a link request the `detail` field in `backlinks_list` with `view=checked`.

A preview buys nothing. Only purchase rights and a matching mandate let `purchases_confirm` place the saved order automatically. Outside the mandate a person decides. Read past AI checks for free with `ai_checks_get`. Include `websiteId` for checks belonging to a website. Use `view=page`, `check`, `module` and `page` to read complete answers starting at page 1. For individual prompts use `promptAnswers`. The REST path is `GET /api/v1/organizations/{organizationId}/ai-checks/{check}/pages/{module}/{page}`.

For saved answers use `ai_visibility_get` with `view=brand_report` and `ai_answers` with `view=cited_domains`. Both are free.
