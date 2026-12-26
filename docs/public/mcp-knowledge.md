# Knowledge through MCP and API

Knowledge holds what is true about a client: brand, offer, audience, goals, rules, facts and decisions. A [connected program](mcp.md) reads it before it works and adds what it learns. A person confirms new entries in the app. Until then `reviewed` is `false`, and no program should treat them as facts.

## Ask like this

- "What do we know about shipping, and is it confirmed?"
- "Remember that we address customers informally from January on."
- "Read our about page and draft the company profile."

## Tools

| Tool               | What it does                                                                                                                      | Right   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `knowledge_get`    | Finds entries by words, category and state, reads one word for word or up to 25 at once, or the company profile                   | `read`  |
| `knowledge_save`   | Adds and changes entries or takes over a public web page. `profile` creates the company profile or proposes a change with sources | `write` |
| `project_remember` | Stores one short decision, goal, rule or fact                                                                                     | `write` |
| `seo_knowledge`    | The built-in SEO rules with their sources and step by step skills, the same for every website                                     | `read`  |

`seo_knowledge` names origin and license of every text: the collection SEO Evidence Skills under CC BY 4.0, or Crawl Foundry under AGPL-3.0 for the [guides of its own](mcp-displays.md#guides).

`project_remember` tells four kinds apart. A rule applies to all future work, such as the form of address. A decision settled one case, with its reason. A goal says what is to be reached, a fact how things are.

A new text replaces the old one, so a program reads the entry first and sends its `version` back. If somebody else was faster, the change is refused.

The first company profile counts at once. Every later change is a proposal. A person confirms or rejects it, in the Action Center or under **Knowledge**.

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
| `GET`, `POST` and `PATCH /company-profile`                               | Read, create and change the company profile        |
| `POST /knowledge/entries`                                                | One short entry, like `project_remember`           |

The built-in SEO knowledge is below `/api/v1/knowledge`, for example `/rules`, `/search` and `/skills`.

## Send a file

Only the REST API takes files: txt, md, docx and pdf of up to about 700 KB, in Base64. Crawl Foundry keeps the text, not the file. Through MCP, a program reads the file itself and sends its text with `knowledge_save`.
