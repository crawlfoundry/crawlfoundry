# Knowledge through MCP and API

Knowledge holds what is true about a client: brand, offer, audience, goals, rules, facts and decisions. A [connected program](mcp.md) reads it before it works and adds what it learns. A person confirms new entries in the app. Programs and briefings read only confirmed entries.

## Ask like this

- "What do we know about shipping, and is it confirmed?"
- "Remember that we address customers informally from January on."
- "Read our about page and draft the company profile."

## Tools

| Tool               | What it does                                                                                                    | Right   |
| ------------------ | --------------------------------------------------------------------------------------------------------------- | ------- |
| `knowledge_get`    | Finds entries by words, category and state, reads one word for word or up to 25 at once, or the company profile | `read`  |
| `knowledge_save`   | Adds and changes entries or takes over a public web page. `profile` proposes a profile with sources             | `write` |
| `project_remember` | Stores one short decision, goal, rule or fact                                                                   | `write` |
| `seo_knowledge`    | The built-in SEO rules with their sources and step by step skills, the same for every website                   | `read`  |

`seo_knowledge` names origin and license of every text: the collection SEO Evidence Skills under CC BY 4.0, or Crawl Foundry under AGPL-3.0 for the [guides of its own](mcp-displays.md#guides).

`project_remember` tells four kinds apart. A rule applies to all future work, such as the form of address. A decision settled one case, with its reason. A goal says what is to be reached, a fact how things are.

A new text replaces the old one, so a program reads the entry first and sends its `version` back. If somebody else was faster, the change is refused.

Even the first profile from a program needs a person to confirm it.

## Website analysis

Use `knowledge_get` with `view: statements` to read confirmed statements and their evidence. Use `knowledge_save` with `action: propose` and an `items` array of `area`, `text`, `page` and `quote`. Use a path on this website or null. In the answer `readAt` says when an analysis read the page, `outdated` that the quote is no longer there, and `shortened` that `view: document` has the rest of a long text. For an answer, `title` holds the question. Only a person with write access can confirm, edit or reject proposals in the app. Changing profile fields requires management access.

`knowledge_preview` needs the knowledge purchase right. It shows the payer, the requests of up to ten pages each and the maximum. `choices` lists the page groups `company`, `offer`, `guide` and `other`, each with its pages and its maximum. Pass `groups` to pick some of them. Without a choice all are read. Several groups together can cost less than each on its own, because they share a request. A direct account pays the provider in USD. The wallet pays in EUR. For `no_audit`, run a site audit first. `no_pages` means that your choice has no readable page. For `setup`, ask the operator to set up AI access. Only `purchases_confirm` with the preview ID starts a paid analysis, subject to the connection budget or human approval.

Check progress with `knowledge_get` and `view: analysis`. `completed` is the last analysis that got through all its pages. Each order reads up to 100 important pages from the latest audit, without legal pages, cart, search and sign-in. Unchanged pages skip the model for free. Page text is discarded. The server checks quotes against the page. A quote alone does not establish that the claim is true. Compare it with the proposed text before accepting. A later analysis leaves confirmed entries intact and skips rejected statements. Cancelling stops further calls and keeps suggestions that are already paid for. Calls already sent can still cost money. An unknown receipt stops the job without resending the call.

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                     | Content                                            |
| ------------------------------------------------------------------------ | -------------------------------------------------- |
| `GET` and `POST /documents`, `GET` and `PATCH /documents/{documentId}`   | Find, add, read and change entries                 |
| `POST /documents/bulk`                                                   | Change several entries at once                     |
| `POST /documents/briefing`                                               | Up to 25 entries in one answer                     |
| `POST /documents/import`, `/documents/import/file`                       | Take over a page or a file                         |
| `DELETE /documents/{documentId}`, `POST /documents/{documentId}/restore` | Trash for 30 days and back                         |
| `GET /documents/export`, `/documents/export/text`                        | Entries as a file, or as one Markdown or JSON text |
| `GET`, `POST` and `PATCH /company-profile`                               | Read or propose a company profile                  |
| `GET` and `POST /knowledge/statements`                                   | Read confirmed statements or propose new ones      |
| `POST /knowledge/analysis/preview`, `GET /knowledge/analysis`            | Preview the price or read progress                 |
| `POST /knowledge/entries`                                                | One short entry, like `project_remember`           |

The built-in SEO knowledge is below `/api/v1/knowledge`, for example `/rules`, `/search` and `/skills`.

## Send a file

Only the REST API takes files: txt, md, docx and pdf of up to about 700 KB, in Base64. Crawl Foundry keeps the text, not the file. Through MCP, a program reads the file itself and sends its text with `knowledge_save`.
