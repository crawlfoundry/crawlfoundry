# Knowledge through MCP and API

Knowledge holds what is true about a client: brand, offer, audience, goals, rules, facts and decisions. A [connected program](mcp.md) reads it before it works and adds what it learns. A person confirms new entries in the app. Programs and briefings read only confirmed entries.

In `knowledge_get` with `view: analysis`, `run.unreadable` and `completed.unreadable` can identify up to 20 skipped pages per run. Each entry gives the requested `path` and a `reason`, such as `redirect`, `robots` or `no_text`. A null reason is unknown. `skipped` counts all skipped pages, including in older runs without this list.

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

To add notes use `knowledge_save` with `action: add` and `documents`. The preview shows whether you can pay for company drafts or website analysis from the Cloud balance. Without permission to buy, `maximumCents` and `chargedCents` are `null` in both `run` and `completed`.

Use `knowledge_site_buy` or `POST /knowledge/brief/preview` to preview the price of a company draft. An existing profile or pending profile proposal returns `conflict`. You need permission to buy in knowledge. Ordering requires a matching owner mandate.

## Website analysis

Use `knowledge_get` with `view: statements` to read confirmed statements and their evidence. Use `knowledge_save` with `action: propose` and an `items` array of `area`, `text`, `page` and `quote`. Use a path on this website or null. In the answer `readAt` says when an analysis read the page, `outdated` that the quote is no longer there, and `shortened` that `view: document` has the rest of a long text. For an answer, `title` holds the question. Only a person with write access can confirm, edit or reject proposals in the app. Changing profile fields requires management access.

`knowledge_preview` requires `buy` for knowledge. It shows the payer, maximum and requests of up to ten pages each. Under `choices`, check page counts and maximum prices for `company`, `offer`, `guide` and `other`. Use `groups` to select groups. By default all are included. Groups can share a request, which can lower the total. Your own provider bills in USD. For `no_audit`, run a site audit. For `no_pages`, select pages with readable text. For `setup`, ask the operator to set up AI access. Only `purchases_confirm` with `previewId` starts a paid analysis within the budget or after individual approval.

Check progress with `knowledge_get` and `view: analysis`. `completed` is the last analysis that got through all its pages. In `knowledge_preview`, set `pages` to an integer from 10 to 500. The default is 100. Pages without a previous result come first. The order uses the latest audit, without legal pages, cart, search and sign-in. Unchanged pages skip the model for free. Page text is discarded. The server checks quotes against the page. A quote alone does not establish that the claim is true. Compare it with the proposed text before accepting. A later analysis leaves confirmed entries intact and skips rejected statements. Cancelling stops further calls and keeps suggestions that are already paid for. Calls already sent can still cost money. An unknown receipt stops the job without resending the call.

Edited statements survive a new analysis even when still open. The app shows “edited by you” or “edited”. The `edit` field is `mine` or `other` in the app. Programs see only `other` for an edit. Without a recorded edit the value is empty. Check whether the original quote still supports the wording.

Analysis and summaries use the most common language of the selected pages, then the website market language, then the interface or supplied language.

Each page contributes roughly its first 5,500 characters. If every page lacks readable text, check whether the site needs a browser to display its content. A later analysis removes unedited open suggestions whose quotes have disappeared and flags confirmed statements when the latest audit reports a redirect or a missing page. This also applies when the analysis reuses all unchanged pages. For a redirect, the warning concerns the original address. Expired entries remain visible and no longer count as confirmed. Cancelled runs show pages read, new statements and costs until dismissed.

Briefs show the profile first. Rules and tone share the remaining places with relevant facts. Content checks give rules and tone priority.

For the built-in agent, `company_profile` starts with the profile and goals, then lists confirmed notes with rules first. For long word lists, pass `nextWordOffset` as `wordOffset` until null. When `notesTruncated` is true, pass `nextOffset` as `offset` to continue. A value of 0 means the first note needs a separate page. Use `query` to search notes and `id` and `part` to read long notes in full.

The confirmed profile can include `words`, up to 100 pairs such as `{"avoid":"cheap","use":"affordable"}`. Each term can have up to 80 characters. Set `use` to null to suggest no replacement. An absent list means no preferences on older profiles. Read it with `knowledge_get` in the profile or a briefing with `includeProfile`, or with `company_profile` in a built-in agent. With `knowledge_save` and `action: profile`, send the full list and `sources`. An empty list proposes removing the preferences. Only a person can approve the change.

Use `knowledge_site_read` with `view: export_text` for the text or `export` for a file. Use `knowledge_site_delete` to delete a document. With `knowledge_site_write`, choose `action: document_restore` to restore it or `profile_change` to change the profile.

## REST paths

These paths are below `/api/v1/sites/{siteId}`.

| Path                                                                     | Content                                            |
| ------------------------------------------------------------------------ | -------------------------------------------------- |
| `GET` and `POST /documents`, `GET` and `PATCH /documents/{documentId}`   | Find, add, read and change entries                 |
| `POST /documents/bulk`                                                   | Change several entries at once                     |
| `POST /documents/briefing`                                               | Up to 25 entries in one answer                     |
| `POST /documents/import`, `/documents/import/file`                       | Take over a page or a file                         |
| `POST /documents/read-source`                                            | Read a public page or file before saving           |
| `DELETE /documents/{documentId}`, `POST /documents/{documentId}/restore` | Trash for 30 days and back                         |
| `GET /documents/export`, `/documents/export/text`                        | Entries as a file, or as one Markdown or JSON text |
| `GET`, `POST` and `PATCH /company-profile`                               | Read or propose a company profile                  |
| `GET` and `POST /knowledge/statements`                                   | Read confirmed statements or propose new ones      |
| `POST /knowledge/analysis/preview`, `GET /knowledge/analysis`            | Preview the price or read progress                 |
| `POST /knowledge/entries`                                                | One short entry, like `project_remember`           |

To look up a chapter, use `seo_knowledge` with `view: chapter`, `topic` and `chapter`. Start with `view: topics` and `view: topic` to find the names. REST uses `GET /api/v1/knowledge/topics`, then `/topics/{topic}` and `/topics/{topic}/chapters/{chapter}` under `/api/v1/knowledge`. The same base offers `/search`, `/rules`, `/rules/{ruleId}`, `/skills` and `/skills/{skill}`.

## Send a file

To preview text without saving it, use `knowledge_save` with `action=read_source` or `POST /documents/read-source`. Put `url` or the file fields `name` and `base64` inside `documentSource`. To save a file, use `knowledge_site_write` with `action=import_file` or `POST /documents/import/file`. Send `name` and `base64` directly in this case. TXT, Markdown, DOCX and PDF are supported. The entire request, including Base64 and JSON, must fit in 1 MiB. Crawl Foundry keeps the text and discards the file.

The app accepts up to six files or HTML folders in 60 seconds per organization and per person across organizations. Each folder counts once. Web addresses do not count.

The app allows five seconds to read each file. If the import is busy, try again in five seconds. That refusal does not count.

If reading takes more than five seconds or needs too much memory, you get `too_large`. Send a shorter section or plain text. For `invalid_request`, check the file. For `unavailable`, ask the operator to check the installation.
