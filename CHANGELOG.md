# Changelog

Crawl Foundry has a [Docker preview](README.md) and no stable release yet. The notes below describe the current source. Die deutsche Fassung steht [weiter unten](#unveröffentlicht).

## Unreleased

- An update no longer stops at its last step when the app or a background job is writing at that moment. You can keep working while search and reports finish preparing.
- The dashboard and client pages no longer wait an extra 20 seconds when they load two reports of the same source, for example for the comparison with the year before. The figures at the top of a client page keep their height while they load.
- In [AI visibility](docs/public/visibility.md#measure-a-question), **Measure now** opens one window where you choose which AI answers: a single one, several or all, each with its usual price. The button that buys names the maximum. If one AI can cost far more than the others, you see the maximum without it.
- In Cloud, you can start tasks on your own computer without reserving or spending Crawl Foundry credit.
- A maker running on your computer can read files from the website’s connected repository and propose a change for your approval.

- Earlier research is easier to read. Each run shows its first keyword, how many more it has and when it started. Country and language show when they differ from your website. The **Not tracked yet** filter moved to the top of the Search Console card.
- Google searches now request the destination of redirects at no extra cost. A search can take up to 260 seconds. You keep the questions, related searches and AI overview even when every website is unknown. An unreadable position does not prove a ranking loss. A paid answer is no longer lost when the clock of your server runs slightly behind the provider.
- When an AI model rejects the agreed maximum at no charge, Crawl Foundry checks its price. If the price went up, you can review it before ordering again. The rejected request is never resent automatically.
- [Content comparisons](docs/public/content.md#compare-a-question) say what is missing and why, such as an empty account at the provider. You can fetch the Google results, one answer or the AI text again on its own. Unknown places stay unknown, questions have to fit your search, and your own page is only chosen when it clearly matches. Stored comparisons follow the same rules. An AI answer that breaks off keeps its usable rows. A question about prices also looks at your price page.

- When the connection drops while you buy answers, a content comparison or a new local location, the price and the order stay until the result is known. A second click no longer starts a second order. Removed files stay removed, and what you type while a file is being read is kept. Schedules refuse dates that do not exist.

- The Action Center now applies “Not true” to all spellings on a suggestion. It uses page impressions to break ties and includes all pages with redirected internal links or broken external links. Pages with the same link targets share one suggestion. The tab opens faster when nothing has changed. Older response times and external link failures need a fresh audit.

- You can plan or decline suggestions based on your own pages again. The Action Center picks the closest matching page to improve, groups duplicate titles and descriptions by text, combines broken links with their destination and lists oversized pages together, largest first. Unchanged checks from the previous rule set remain available. The Suggestions tab links to Site Audit when a new crawl is needed.

- Supplier costs and estimates use euros when a rate is available. Focus a price to check the original dollars. Spending and local click price exports keep both currencies side by side.

- The Action Center groups keyword variants, points to an existing page when one fits and can show second-page opportunities without clicks. It rechecks untouched tasks after the update. Audits recognize accessible heading names before and after scripts run.
- Repeated audit findings now take one task per group, even for more than 200 pages. The task and agent brief show five examples and point to the full finding. Rechecks count the pages still affected and require every page to pass before marking the fix complete. Decline or undo the whole group at once. Click losses show both periods. Filed suggestions show the saved page and search term or audit rule when available.
- Review Action Center suggestions with evidence, plan them together or decline them with a reason. You can undo a decision until work starts. Connected programs need read access to each source to see its suggestions and archive entries.
- Keyword research skips unusable saved terms and explains rejected entries. Lists can be saved in large libraries. Keyword and ranking previews show which terms are left out and price the remaining ones.
- Search and name fields flag unreadable input. The audit searches URLs and accepts emoji. Long backlink searches stay editable. Task history explains older dismissal notes and completed work.
- A double click or repeated Enter no longer confirms a purchase or pauses a keyword import. Budget fields reject ambiguous amounts. Schedules flag end dates before the start, and backlink imports explain the 5,000-row limit.
- Domain opportunities show an empty state without search volume. Page errors keep navigation available. After a session expires, sign in again in the same tab to resume longer texts. Task and question fields explain invalid entries. Save errors and singular counts are clearer.
- The Action Center has a new **Suggestions** tab. It shows one suggestion after the other with its measurement, the steps and the sources. Add it to your plan or decline it with a reason, and undo that until work starts. The tab replaces the **Plan from data** button. Programs can use the same review and archive.
- Tasks you write yourself now show **Open** and no longer count as waiting for approval. If the reason for a task is gone while somebody works on it, its card only asks whether you still need it.

- The Action Center keeps distinct pages and search terms separate, finds older tasks and checks outstanding fixes on the next crawl. Redirect tasks are offered only for missing pages (404 or 410).
- Keyword imports keep measurement dates and skip faulty rows. Large monthly totals load correctly. The topic matrix shows your statuses, distinguishes zero from missing volume and opens the exact topic.

- Domain history respects your dates. Bulk checks keep list names separate from check numbers and recommend only domains with a measured spam score.
- Competitor comparisons distinguish missing figures from zero. Adding a competitor and undoing the change preserves its name.
- Keyword and question searches keep your full input so you can correct it when you enter more than 20 terms. Trends leave out conflicting months. Ranking summaries exclude unconfirmed changes, and result histories flag unreadable positions.
- Overlapping backlink lists no longer suggest false losses. Link strength uses measured values only. Local rankings keep grids separate and flag missing results before suggesting a wider area.

- AI visibility highlights the names it counts, respects overlapping exclusions and skips empty answers. Questions and sources also open with more than 100 imported models.
- REST and MCP can name an unnamed client. Run exports include authorized agent runs. Link checks show settled costs for past and new orders. Preview lines add up to the total.
- Programs get clearer errors for missing requirements, unknown IDs and invalid alerts. Changing an AI question’s topic updates its version. The German API reference translates common parameters and both versions give REST paths.
- Keyword schedules guard against duplicate purchases. [Connected programs](docs/public/mcp.md) find AI checks across authorized websites, use the agreed payer for example checks and see the most severe page findings first.
- [Top-up confirmations](docs/public/payments.md) now distinguish the amount paid, the credit and any bonus. New bookings keep the total and available balance before and after the top-up. The window leads back to the page you came from, and the balance in the header counts up after you close it. While you choose an amount, a bar shows your balance before and after it. A supplier balance in the header is now shown in euros. Failed, cancelled and expired payments each name the next step.
- [Content comparisons](docs/public/content.md) show one preview with separate maximum prices for data and text. Text analysis shares space across long pages and charges your balance only for valid replies. Matching measurements can be reused for 24 hours. Tasks show the question and the target page when available.
- [Compare a question](docs/public/content.md#compare-a-question) in four steps: what people want to know, who answers it, what is missing on your page and what to write. Every quote opens its source. At the end you have a draft or a task.
- [Content comparisons](docs/public/content.md#what-a-content-comparison-costs) show one preview with separate maximum prices for data and text. Matching measurements can be reused for 24 hours. Tasks show the question and the target page when available.
- Connect Claude, ChatGPT or Gemini right where you ask, beside a text or under [My account](docs/public/chat.md#who-pays-for-chat-and-writing). You always see who answers, why something does not work and what helps. Your balance only pays after a click of its own and its price.

- The Claude starter shows your account name and app address after pairing. A password change, reset or account block disconnects computers you paired. Only installation operators can manage ChatGPT, even without organization membership.

- [Your computer](docs/public/external-agent.md) accepts your Claude or ChatGPT subscription by default. Scheduled use needs your permission when connecting. API keys still work as before. Operators can disable subscriptions with `CF_COMPUTER_SUBSCRIPTION=0`.
- [Chat and writing](docs/public/chat.md) use your chosen connection or the most recent one. Google bills you directly for Gemini with your personal key. Interrupted Claude requests record a reason and never restart automatically.
- Self-hosted operators on a private computer can use their [ChatGPT plan](docs/public/chat.md) for chat, company descriptions and review drafts. A paused plan stops the request. Texts prefer an existing provider key over Connect.
- The [Claude starter](docs/public/claude-starter.md) uses your own subscription for chat and writing. If your computer is off, questions stay unsent and text requests can wait up to 24 hours. You can cancel them.

- Long names and words wrap or shorten instead of pushing pages and windows apart. Close and Next stay in reach on every screen.

- [Analyze one competitor](docs/public/competitor-study.md) for free. Compare strong and weak articles, inspect evidence and turn an idea into an Action Center task. Optional AI wording requires your own account.

### Dashboard and jobs

- Open the jobs behind each website’s figures. Filter by agent or start time and stop several eligible jobs at once.

- Compare Google and Bing and export visitor data. When comparing with last year, the limit of 90 days applies only to individual Google Search rows. Saved totals can cover longer periods.

- Purchases through your own provider account are now priced in euros everywhere. Hover over or tap a price to see the exact dollar invoice, the unit price and the exchange rate. The items always add up to the total. See [prices in euros](docs/public/spending.md#prices-in-euros).

- If part of an order is missing, the window shows what has arrived, what is missing and why, what was charged and what another attempt costs.

### Research

- Start [keyword research](docs/public/keyword-discovery.md) with free suggestions and searches from saved AI answers. Without a selection, you buy metrics only for visible keywords.

- Request up to 250 AI questions at a time. At 5,000 suggestions per search, REST and MCP report how many new questions did not fit.

- You need purchase permission to see research costs in the app’s job list.

- Research exports now respect the permissions for purchased link metrics independently of imported search volume.

- Prompt Explorer and the AI checker show for each question whether an answer names or links to your brand and which watched competitors appear. You can filter and export stored answers for free.

### Keyword research

- Choose either connected account or both for related keywords and Google questions. Check both prices together and follow each order separately. Find untracked Search Console queries and searches shared by several AI models for free.

### Keyword database

- Import up to 10,000 keywords at once, including from Excel. Filter saved views by question, intent or measured search features.

- Request metrics for up to 1,000 saved keywords at once. The same limit applies to local search volume. Missing local figures stay blank.

- You can reuse keyword metrics for free for 30 days from the day you fetched them.

- Price filters apply across currencies until you choose one. This includes existing rules and saved views.

### Competitors and backlinks

- Crawl Foundry now saves empty reports for reuse and keeps the rows you receive even when the supplier gives no total.

- The heatmap counts competitor subdomains. Your results count only for you. “Only you” may show fewer keywords. Best positions and gaps can change. Past daily totals stay the same.

- “Only you” requires complete lists for every selected competitor. REST and MCP flag missing lists. An incomplete list cannot prove a loss.

- Compare up to 1,000 domains at once. Each website shows your last 20 domains. You can preview saved data for up to 20 suggestions for free.

- Backlink alerts count each referring domain once. You can add a separately priced list to catch late losses. A missing entry alone no longer counts as a loss.

- Backlink schedules pause if the remaining total cannot cover the next order. Pending orders count too.

- Choose an earlier day for backlink lists and exports. Losses then match that day.

- Export saved links, referring domains and anchor texts from the second source.

- **Fetch data** now groups its reports into keywords, backlinks and competitors, with one price per line and the total next to the button.
- Opening Backlinks never looks like a fetch any more. The button shows the date of the data in its tooltip and marks parts that did not arrive. Only an order under way shows that links are being fetched.

### Site Audit

- Site Audit keeps completed requests and waiting times after a restart. Missing comparison pages and unchecked sitemap entries no longer count as fixes. JavaScript audits can save all pages within the selected limit.
- Site Audit now distinguishes hidden headings, article headers and image variants. It keeps measured link errors in partial runs and counts clicks from the homepage.
- Site Audit now flags lost content and links after JavaScript, compares desktop and mobile content by words and structured data by type, and checks independent items even when another block is unreadable.
- **What matters first** ranks all findings: errors before warnings, then by Google clicks to the affected pages. Each finding leads in one click to its pages, the fix and an Action Center task.
- Site Audit shows the [structure of your website](docs/public/site-audit.md#find-weakly-linked-pages) by folder and clicks from the homepage, and a comparison of two crawls with new, fixed and unchanged findings.
- Site Audit compares preferred addresses and language links across page headers, HTML and sitemaps. Incomplete sitemaps and unanswered requests no longer count as evidence that a page is missing or broken.
- Site Audit respects robots.txt on external links, leaves uncertain results open and checks redirects against the destination. Page details show search engine restrictions and the time of external checks. Response times now use the first byte.
- Site Audit reports error pages that answer with status 200 and lists empty answers (204) as pages.
- Site Audit separates unchecked items from passed checks. Rule set 15 starts a new comparison series. Skipped pages and failed checks no longer look like fixes. Large image counts are shown as lower bounds.

- Check up to 5,000 pages per crawl. On your own installation the operator can approve up to 10,000 for your website.

- New runs and schedules for up to 5,000 pages check up to 500 files by default. Existing schedules keep their scope until edited. Skipped checks leave file issues open.

- Track up to 50,000 pages in the Google index through Search Console. Google allows 2,000 checks per property per day.

- Checking subdomains shows the domain in findings, page details and link exports.

- Schedules keep the selected folders, sitemap or exact list of pages. If the selection cannot run, the crawl does not start.

- The file check also flags empty files, wrong file types, missing cache instructions and slow responses without extra requests.

### Rankings and Local

- Choose 24 months in Rankings and compare periods of equal length. REST and MCP accept up to 732 days. Charts mark Google updates.

- Set the device, location and search depth per website for new keywords. Choose between 10 and 100 results in steps of ten.

- Take over the keywords of one device on the other: all of them, a list, a tag or single ones. You see the price of the first measurement before you confirm.

- The buttons at the top of Rankings and the other areas stay in place while prices load and measurements run.

- Protection against shortened results costs one extra results page. The maximum includes a possible second check if a ranking disappears. You pay for it only if it runs.

- Compare local web and Google Maps rankings on a grid. Cloud charges for delivered points. Connect charges for each request the supplier answers, even if the result is unreadable.

### Content

- Use page scores and saved search results to plan briefs. Check drafts against confirmed facts for free. For missing pages you can plan redirects or link removal even without a score.

### AI visibility

- Google AI answers now show Search Console clicks and impressions, trends, comparisons and top pages. The figures are included in search totals and available in Site Audit, Content, Action Center, exports, REST, MCP and chat.

- You need management access to change the website’s AI schedule. Before adding questions you see how many fit the approved maximum.

- Individual AI answers and Prompt Explorer count towards your budget even with your own provider account.

- Compare mentions and citations by assistant, topic and competitor. You choose app answers separately. The Gemini app is unavailable while you track a question in German.

### Reports

- Share reports with your logo by link or email. You can attach a PDF through your mail server. If it exceeds 7 MB or you edit the report before delivery, the email only includes the link.

- Clients can approve a shared report or ask up to three questions. You see the response beside the report and in the notifications.

- Editors can schedule reports. You need management access to choose recipients or send a report immediately.

- Purchased backlinks appear in client reports only after the operator approves this use.

- You may share purchased rankings only with the website’s client and only if the supplier allows it. The same restriction covers custom text for periods with purchased data. Anonymous links are blocked in those cases.

- Unsubscribe links for reports and alerts keep recipient addresses private.

- Add the optional **Completed work** chapter to show finished tasks, next steps and measured results.

### Knowledge

- The app reads documents and HTML files in isolation. Update soon to get this protection.

- You can import six files per minute per person and per organization. Reading stops after five seconds per file.

- Review text from pages, PDFs or Word files before saving it. Analyze up to 500 pages at a time. Programs and briefs use confirmed facts.

### Action Center and agents

- Review the evidence and expected benefit before selecting tasks from stored data. Related findings for the same page now share a task. New measurements mark work that needs review and retire untouched tasks that no longer apply without counting a success.
- Keyword gaps need evidence from your website. Search losses require comparable periods. The schedule preview shows when planned audits exceed the monthly limit. A site refusing an external link check leaves the link unverified.

- The plan opens in Kanban by default. You can switch to the list. Your browser remembers your choice.

- Review proposed changes before approving them for GitHub. Compare Google clicks on up to 50 pages per task for the 28 days before and after the change.

- You can still answer an open question after 200 steps on a task. Open questions block submission. Sending work back stops further publication.

- Operators can enable immediate revocation of GitHub access.

- Use your own AI account or a local model for agents. Manual and scheduled runs have the same maximum per run. Paying for runs from your balance is not enabled yet.

- Agents working on a task can propose changes to existing files in the connected GitHub project. You review one untested proposal per run.

- Changes can go live in GitHub projects that require squash or rebase.

### Search

- The page title ends the navigation path. Ctrl+K or ⌘K opens search on the right of the header. Search app areas and websites for free. On the current website you can also find keywords, crawled pages, tasks and reports.

- Website search accepts 2 to 100 characters and returns up to four results per category. The app shows up to nine results and allows five requests per second per session.

- **Ask AI** is always the first entry in search. While chat is off, owners and admins turn it on right there and their question continues. Everyone else reads who can help.

- Search understands everyday words in German and English. It leads to tabs, settings and individual audit checks. Without a match, you can research the text as a keyword or open it as a domain.

- Your private history keeps up to 20 opened results per website for 90 days. Search shows the latest four. Delete one or all. REST and MCP searches stay out of this history.

- Private chat is off by default on your own installation. The limits are €1 per conversation and €20 per month for the organization. Cloud chat is not available yet.

- Chats expire 90 days after the last question. Your organization can choose 30 or 365 days. Shorter periods also apply to existing chats.

- Signing out ends the chat’s access to website data. The chat can use purchased figures only if the supplier allows both chat and MCP access.

- Chats stay with the original client. Even an empty chat prevents you from correcting the website’s domain.

- **Show all matches** opens every match in a bar beside the page. It stays open while you move between pages.

- [Website chat](docs/public/chat.md) answers questions in the same bar with the page behind each figure. Owners and admins turn it on under **Modules**. Operators can set up a local model under **Providers**.

### Account and organization

- Hide chat, text suggestions and agents [for yourself](docs/public/account.md#hide-ai-features) in your account. Other members keep them, and AI visibility stays.

- Only the owner can appoint, change or remove admins. Editors can buy data within their allowance. Permanent deletion requires management access.

- Archiving pauses invitations. Pending invitations drop deleted clients and websites as well as transferred websites. The same link still works for the rest.

- Hiding a module pauses schedules, purchases and agent starts. Public links to hidden reports stop working.

- The three latest password reset codes work once each for 24 hours. Each has 12 characters. Changing your password invalidates all codes and ends all sessions.

- Deleting your account removes your permission to change website budgets. Existing limits and grants to others remain.

- Downloads of organization exports recheck your current permissions and website access. Recreate older spending and activity exports after updating.

- Before you buy, you see who pays, what you can reuse for free, the maximum charge and the tightest budget. Receipts keep the original payer when you switch accounts.

- New monthly budgets for clients and websites include earlier spending and reservations. Connect purchases count by receipt date.

- When you first set a daily limit, it includes all purchases your organization already made that day.

- Spending limits for checks and local search volume now include orders still awaiting receipts.

- Monthly spending no longer shows email addresses used as names.

- With Polar you can top up any whole euro amount from €5 to €200. Your balance shows what you can spend today and groups spending by current client.

- Long lists in dialogs now have pages. Longer forms and purchases take you through the steps one at a time.

- Owners and admins can let team members change the budgets of individual websites.

### Operators

- Cloud operators need two-step sign-in to see installation status.

- Expired signup requests can no longer be approved.

- Review costs and margins by channel. The monthly OpenRouter limit includes Cloud and Connect sales. You can pause supplier purchases across both channels.

- In Cloud, teams without a qualifying top-up share up to 10% of the monthly OpenRouter budget. Pending and unusable texts count towards a separate daily limit.

- Each approval authorizes at most one Polar refund. Keep live payments off in the Docker preview. [Check pending refunds](docs/public/payments.md) from 0.0.2 before updating.

- After a Polar payment, the address in your browser no longer grants access to the customer portal.

- Organizations take turns running agents. You can set 1 to 8 simultaneous runs.

### Connect

- [Connect](docs/public/connect.md) keeps existing offers available to installations on 0.0.5 and 0.0.6. New products require support on both sides.

- Connect shows the maximum price for available tools. Paying for company descriptions and review replies from your balance is not enabled yet. Email delivery through Connect is also unavailable.

- Connect rechecks the connection before sending each request. Revoked purchase rights also apply to pending text requests.

- Connect charges for saved research results, including valid empty lists. You see the price for an empty list in advance. Unreadable research replies cost nothing in Cloud or through Connect.

- After 20 unusable or uncollected answers in a day, Connect pauses AI measurements and tools for that payer until midnight UTC. This includes app answers. Only answers for which the supplier charges up to the maximum count here.

- Answers above the maximum are free. After 20 in one day, Connect pauses purchases only on that connection until midnight UTC.

### API and MCP

- Existing read keys for one website still work. You can no longer create them. Use a connection with read access instead.

- As owner you can change which clients and websites a connection may access. Its budget still covers only the websites you approved.

- Organization records require team read permission and access to the whole organization. Selecting websites individually does not qualify.

- On your own installation, an admin must allow programs to read or buy SEO data separately for each supplier account. Admins can revoke permission at any time.

- Programs need a saved preview, purchase permission and an owner’s spending mandate for agent runs, company descriptions and review replies. Runs also require permission to start them.

- Each paid run on a program’s schedule counts as one purchase. Restored schedules stay paused until you confirm the price again.

- Creating tasks from keyword gaps requires write access to both Competitors and the Action Center.

- To stop a domain check from the job list, a program must be allowed to run checks in that area.

- After a wait, programs need fresh permission checks to save website settings, disconnect or pause agents. Programs see activity only for websites they can still access.

- An unknown ID on the website now returns an error instead of an empty list. REST errors follow RFC 9457 and include a code and a reference.

- If the same AI question is already running, confirming the purchase returns a conflict (409).

- When an AI answer is missing, REST and MCP now report the citation as unknown.

- Domain previews price advertising keywords and lost keywords separately. A request for lost keywords alone through Connect returns 409. Mixed previews flag the omitted list and exclude it from the price.

- MCP marks organization, connection and model names as external text. This includes assistant IDs based on model names, plus schedule names and keyword matches in errors.

- Cost fields are always present. Without permission to buy in that area they are `null`.

- Programs can plan, change, pause and resume local measurements, ask your own models and read stored AI answers in full with their sources.

- Calculate monthly costs per client, page through all search results, filter runs by your connection and export the audit report as Markdown.

### Installation and updates

- **Security update:** This version uses Node.js 24.24.0 and Hono 5.0.6. We recommend that all installations update.

- [Install or update](docs/public/installation.md) on Windows, macOS or Linux. Installing from source requires Git and Node.js 24 with Corepack, starting at 24.15. Docker must run locally with Linux containers on AMD64 and Compose.

- New standard online installations send the phrase, country and language to Google for free suggestions as you type. Updates keep your previous setting.

- New online installations can crawl public websites without a contact address. Crawls stay off if isolation is unavailable.

- Docker encrypts daily backups and verifies each by restoring it. Keep the recovery key separate. Store a backup copy on another device.

- Signed updates check free space and verify a backup before switching versions. Changes to managed service files stop the update. You can resume an interrupted update.

- After a restore, the amount for a stopped agent run without a receipt stays reserved in the budget.

## Unveröffentlicht

- Ein Update bricht nicht mehr im letzten Schritt ab, wenn die App oder ein Hintergrunddienst gerade etwas speichert. Du kannst weiterarbeiten, während Suche und Berichte noch vorbereitet werden.
- Dashboard und Kundenseiten warten nicht mehr 20 Sekunden zusätzlich, wenn sie zwei Berichte derselben Quelle laden, etwa für den Vergleich mit dem Vorjahr. Die Zahlen oben auf einer Kundenseite behalten beim Laden ihre Höhe.
- In der [KI-Sichtbarkeit](docs/public/de/visibility.md#eine-frage-messen) öffnet **Jetzt messen** ein Fenster. Dort wählst du, welche KI antwortet: eine allein, mehrere oder alle, jede mit ihrem üblichen Preis. Der Kaufknopf nennt den Höchstpreis. Kann eine KI deutlich teurer werden als die anderen, siehst du den Höchstpreis ohne sie.
- In der Cloud kannst du Aufgaben auf deinem Computer starten, ohne Guthaben bei Crawl Foundry zu reservieren oder auszugeben.
- Ein Maker auf deinem Computer kann Dateien aus dem verbundenen Repository der Website lesen und dir eine Änderung zur Freigabe vorschlagen.

- Frühere Recherchen sind leichter zu lesen. Jede Zeile zeigt das erste Keyword, wie viele folgen und wann du gestartet hast. Land und Sprache stehen dabei, wenn sie von deiner Website abweichen. Der Filter **Noch nicht beobachtet** sitzt jetzt oben in der Karte der Search Console.
- Bei Google-Suchen fragen wir die Ziele von Weiterleitungen ohne Aufpreis ab. Eine Suche kann bis zu 260 Sekunden dauern. Du behältst Fragen, ähnliche Suchen und die KI-Übersicht, auch wenn alle Websites unbekannt bleiben. Ein unlesbarer Platz belegt keinen Rankingverlust. Eine bezahlte Antwort geht nicht mehr verloren, wenn die Uhr deines Servers leicht nachgeht.
- Lehnt ein KI-Modell deinen Höchstpreis kostenlos ab, prüft Crawl Foundry den Preis. Ist er gestiegen, kannst du ihn vor einem neuen Auftrag prüfen. Die abgelehnte Anfrage wird nicht automatisch wiederholt.
- Der [Content-Vergleich](docs/public/de/content.md#eine-frage-vergleichen) sagt, was fehlt und warum, zum Beispiel bei leerem Guthaben beim Anbieter. Google-Ergebnisse, einzelne Antworten und den KI-Textvergleich kannst du einzeln erneut abrufen. Unbekannte Plätze bleiben unbekannt, Fragen müssen zu deiner Suche passen, und deine Seite wird nur bei einem klaren Treffer gewählt. Das gilt auch für gespeicherte Vergleiche. Bricht eine KI-Antwort ab, bleiben ihre brauchbaren Zeilen erhalten. Bei Preisfragen prüfen wir auch deine Preisseite.

- Bricht die Verbindung beim Kauf von KI-Antworten, eines Content-Vergleichs oder eines neuen Standorts ab, bleiben Preis und Auftrag stehen, bis das Ergebnis klar ist. Ein zweiter Klick löst keinen zweiten Auftrag mehr aus. Entfernte Dateien bleiben entfernt, und was du während des Einlesens tippst, bleibt erhalten. Zeitpläne lehnen Tage ab, die es nicht gibt.

- „Stimmt nicht“ gilt im Action Center für alle Schreibweisen auf einer Karte. Bei gleich passenden Seiten entscheiden die Impressionen. Du siehst alle Seiten mit weitergeleiteten internen Links oder kaputten externen Links. Seiten mit denselben Linkzielen teilen sich einen Vorschlag. Der Reiter öffnet schneller, wenn sich nichts geändert hat. Für ältere Antwortzeiten und kaputte externe Links brauchst du ein neues Site Audit.

- Du kannst Vorschläge aus Messdaten eigener Seiten wieder einplanen oder ablehnen. Das Action Center nennt die passendste Seite zum Verbessern. Es bündelt gleiche Titel und Beschreibungen, kaputte Links mit ihrem Ziel und zu große Seiten mit den größten zuerst. Unveränderte Prüfungen aus dem vorherigen Regelstand bleiben nutzbar. Ist ein neuer Crawl nötig, kommst du direkt zum Site Audit.

- Anbieterpreise und Ausgaben erscheinen in Euro, wenn ein Kurs vorliegt. Mit der Tabulatortaste siehst du den ursprünglichen Dollarbetrag. Beim Export von Ausgaben und lokalen Klickpreisen stehen beide Währungen nebeneinander.

- Das Action Center bündelt ähnliche Suchbegriffe, zeigt dir die passende eigene Seite und erkennt Chancen auf der zweiten Ergebnisseite auch ohne Klicks. Nach dem Update prüft es unberührte Aufgaben erneut. Die Website-Prüfung erkennt beschriftete Überschriften vor und nach dem Laden.
- Wiederkehrende Fehler prüfst du in einem Vorschlag. Du entscheidest einmal und verfolgst jede Seite einzeln. Bei Klickverlusten siehst du beide Zeiträume. Die Ablage zeigt die gespeicherte Seite und den Suchbegriff oder die Fehlerregel, sofern vorhanden.
- Im Action Center kannst du Vorschläge mit Belegen prüfen, gemeinsam einplanen oder mit Grund ablehnen. Solange niemand angefangen hat, kannst du die Entscheidung zurücknehmen. Verbundene Programme sehen Vorschläge und Einträge in der Ablage nur für Quellen, die sie lesen dürfen.
- Die Keyword-Recherche überspringt unbrauchbare gespeicherte Begriffe und erklärt abgelehnte Eingaben. Auch in großen Datenbanken kannst du Listen speichern. Vor dem Kauf siehst du, welche Keywords ausfallen und was die übrigen kosten.
- Suchfelder und Namen weisen auf unlesbare Eingaben hin. Die URL-Suche im Audit akzeptiert Emoji. Lange Backlink-Suchen kannst du korrigieren. Der Aufgabenverlauf erklärt ältere Ablehnungen und umgesetzte Aufgaben.
- Ein Doppelklick oder zweimal schnell die Eingabetaste bestätigt keinen Kauf und hält keinen Keyword-Import an. Budgetfelder weisen mehrdeutige Beträge zurück. Zeitpläne melden ein zu frühes Ende sofort. Beim Linkimport siehst du die Grenze von 5.000 Zeilen.
- Die Domain-Chancen zeigen an, wenn Suchvolumen fehlt. Bei einem Seitenfehler bleibt das Menü erreichbar. Nach erneuter Anmeldung im selben Tab kannst du längere Texte fortsetzen. Aufgaben und Fragen erklären ungültige Eingaben. Fehler beim Speichern und einzelne Einträge sind klarer benannt.
- Das Action Center hat einen neuen Reiter **Vorschläge**. Er zeigt einen Vorschlag nach dem anderen mit Messwert, Schritten und Quellen. Du übernimmst ihn in den Plan oder lehnst ihn mit einem Grund ab. Solange niemand angefangen hat, nimmst du die Entscheidung zurück. Der Reiter ersetzt den Knopf **Aus Daten einplanen**. Verbundene Programme können die Durchsicht und die Ablage ebenfalls nutzen.
- Selbst angelegte Aufgaben zeigen jetzt **Offen** und zählen nicht mehr als wartende Freigabe. Entfällt der Grund für eine Aufgabe, an der schon jemand arbeitet, fragt ihre Karte nur, ob du sie noch brauchst.

- Das Action Center hält unterschiedliche Seiten und Suchbegriffe auseinander, findet ältere Aufgaben und prüft ausstehende Korrekturen beim nächsten Crawl. Weiterleitungen schlägt es nur für fehlende Seiten vor (404 oder 410).
- Beim Keyword-Import bleiben Messtage erhalten und fehlerhafte Zeilen außen vor. Große Monatssummen laden wieder. Die Themenmatrix zeigt deine Status, unterscheidet Null von fehlenden Werten und öffnet das gewählte Thema.

- Der Domainverlauf hält deinen Zeitraum ein. Massenprüfungen trennen Listennamen von Prüfnummern und empfehlen nur Domains mit gemessenem Spam-Wert.
- Der Wettbewerbsvergleich unterscheidet fehlende Werte von null. Wenn du einen Wettbewerber aufnimmst und das rückgängig machst, bleibt sein Name erhalten.
- Gibst du mehr als 20 Begriffe ein, bleibt deine Eingabe in der Keyword- und Fragensuche vollständig erhalten. Du kannst sie vor dem Start korrigieren. Trends lassen widersprüchliche Monate aus. Rankings zählen nur bestätigte Änderungen und markieren unlesbare Plätze im Verlauf.
- Überschneidungen in Backlink-Listen führen nicht mehr zu falschen Verlustmeldungen. Die Linkstärke nutzt nur gemessene Werte. Lokale Rankings trennen Raster und weisen bei Lücken zuerst auf fehlende Ergebnisse hin.

- Die KI-Sichtbarkeit hebt gezählte Namen hervor, beachtet überlappende Ausschlüsse und lässt leere Antworten aus. Fragen und Quellen öffnen sich auch bei mehr als 100 importierten Modellen.
- Über REST und MCP kannst du einem Kunden erstmals einen Namen geben. Beim Export von Läufen sind freigegebene Agentenläufe dabei. Läufe und Ausgaben zeigen auch die Kosten früherer Linkprüfungen. Die Posten der Vorschau ergeben zusammen den Höchstpreis.
- Programme erfahren genauer, was fehlt oder welche Meldung zu einem Zeitplan passt. Wenn du das Thema einer KI-Frage änderst, bekommt sie eine neue Version. Die deutsche Anleitung erklärt häufige Angaben auf Deutsch. Beide Fassungen nennen die REST-Pfade.
- Kennzahlen-Zeitpläne schützen vor Doppelkäufen. [Verbundene Programme](docs/public/de/mcp.md) finden KI-Prüfungen auf freigegebenen Websites, nutzen bei Beispieldaten den vereinbarten Zahler und sehen die schwersten Seitenbefunde zuerst.
- Die [Bestätigung deiner Aufladung](docs/public/de/payments.md) unterscheidet Zahlung, Gutschrift und Bonus. Bei neuen Aufladungen bleiben das gesamte und das sofort verfügbare Guthaben davor und danach nachvollziehbar. Das Fenster führt zurück zur Seite, von der du kamst. Nach dem Schließen zählt das Guthaben in der Kopfzeile hoch. Schon beim Auswählen zeigt ein Balken dein Guthaben vorher und danach. Ein Guthaben beim Datenanbieter steht in der Kopfzeile jetzt in Euro. Fehlgeschlagene, abgebrochene und abgelaufene Zahlungen nennen jeweils den nächsten Schritt.
- Beim [Content-Vergleich](docs/public/de/content.md) siehst du die Höchstpreise für Daten und Text getrennt und bestätigst sie zusammen. Passende Messungen kannst du 24 Stunden lang kostenlos wiederverwenden. In Aufgaben siehst du die Frage und, falls vorhanden, die Zielseite.
- [Vergleiche eine Frage](docs/public/de/content.md#eine-frage-vergleichen) in vier Schritten: was Suchende wissen wollen, wer es beantwortet, was bei dir fehlt und was du schreibst. Jedes Zitat öffnet seine Quelle. Am Ende hast du einen Entwurf oder eine Aufgabe.
- Beim [Content-Vergleich](docs/public/de/content.md#was-ein-content-vergleich-kostet) siehst du die Höchstpreise für Daten und Text getrennt und bestätigst sie zusammen. Passende Messungen kannst du 24 Stunden lang kostenlos wiederverwenden. In Aufgaben siehst du die Frage und, falls vorhanden, die Zielseite.
- Verbinde Claude, ChatGPT oder Gemini direkt bei deiner Frage, neben einem Text oder unter [Mein Konto](docs/public/de/chat.md#wer-zahlt-für-chat-und-texte). Du siehst immer, wer antwortet, warum etwas nicht geht und was hilft. Dein Guthaben zahlt nur nach einem eigenen Klick und mit Preis.

- Der Claude-Starter zeigt nach dem Verbinden deinen Namen und die App-Adresse. Ein Passwortwechsel, eine Rücksetzung oder eine Kontosperre trennt deine gekoppelten Computer. Nur als Betreiber kannst du ChatGPT verbinden und trennen, auch ohne Mitgliedschaft in einer Organisation.

- Auf [deinem Computer](docs/public/de/external-agent.md) kannst du ab Werk dein Claude- oder ChatGPT-Abo nutzen. Für Zeitpläne gibst du beim Verbinden deine Zustimmung. API-Schlüssel funktionieren wie bisher. Als Betreiber kannst du Abos mit `CF_COMPUTER_SUBSCRIPTION=0` ausschalten.
- Für [Chat und Texte](docs/public/de/chat.md) gilt deine Wahl oder die zuletzt hergestellte Verbindung. Mit deinem persönlichen Gemini-Schlüssel erhältst du die Rechnung von Google. Bei einem Abbruch siehst du den Grund. Claude startet den Auftrag nie von selbst erneut.
- Betreibst du Crawl Foundry auf deinem eigenen Rechner, kannst du dein [ChatGPT-Abo](docs/public/de/chat.md) für Chat, Firmentexte und Antworten auf Rezensionen nutzen. Pausiert das Abo, stoppt die Anfrage. Für Texte hat dein eigener Schlüssel Vorrang vor Connect.
- Mit dem [Claude-Starter](docs/public/de/claude-starter.md) nutzt du dein eigenes Abo für Chat und Texte. Ist dein Computer aus, bleibt deine Frage ungesendet. Texte können bis zu 24 Stunden warten. Du kannst sie abbrechen.

- Lange Namen und Wörter brechen um oder werden gekürzt und schieben Seiten und Fenster nicht mehr auseinander. „Schließen“ und „Weiter“ bleiben auf jedem Bildschirm erreichbar.

- Mit der [Tiefenanalyse](docs/public/de/competitor-study.md) vergleichst du kostenlos starke und schwache Beiträge eines Wettbewerbers. Prüfe die Belege und übernimm eine Idee als Aufgabe ins Action Center. Für bessere Formulierungen per KI brauchst du einen eigenen Zugang.

### Dashboard und Aufträge

- Öffne zu jeder Website die passenden Aufträge. Filtere nach Agent oder Startzeit. Aufträge, die sich anhalten lassen, kannst du gemeinsam stoppen.

- Vergleiche Google und Bing und exportiere Besucherdaten. Beim Vorjahresvergleich gelten die 90 Tage nur für einzelne Zeilen der Google-Suche. Gespeicherte Summen kannst du über längere Zeiträume vergleichen.

- Käufe über deinen eigenen Anbieterzugang stehen jetzt überall in Euro. Zeig auf einen Preis oder tippe ihn an. Dann siehst du die genaue Rechnung in Dollar, den Einzelpreis und den Kurs. Die Posten ergeben immer die Summe. Mehr dazu unter [Preise in Euro](docs/public/de/spending.md#preise-in-euro).

- Fehlt bei einem Auftrag etwas, zeigt das Fenster, was schon da ist, was fehlt und warum. Dazu siehst du, was bisher berechnet wurde und was der neue Versuch kostet.

### Recherche

- Starte die [Keyword-Recherche](docs/public/de/keyword-discovery.md) mit kostenlosen Vorschlägen und Suchanfragen aus gespeicherten KI-Antworten. Ohne Auswahl kaufst du nur Kennzahlen für sichtbare Keywords.

- Rufe bis zu 250 KI-Fragen auf einmal ab. Bei 5.000 Vorschlägen je Recherche zeigen dir REST und MCP, wie viele neue Fragen keinen Platz mehr hatten.

- In der Auftragsliste der App siehst du Recherchekosten nur mit Kaufrecht.

- Beim Export deiner Recherche gelten die Rechte für gekaufte Linkwerte unabhängig vom importierten Suchvolumen.

- Im Prompt Explorer und im KI-Checker siehst du je Frage, ob die Antwort deine Marke nennt oder verlinkt und welche beobachteten Wettbewerber vorkommen. Gespeicherte Antworten kannst du kostenlos filtern und exportieren.

### Keyword-Recherche

- Wähle für verwandte Keywords und Google-Fragen einen deiner beiden Zugänge oder beide. Du siehst beide Preise zusammen und verfolgst jeden Auftrag einzeln. Finde kostenlos Suchanfragen, die du noch nicht beobachtest oder die mehrere KI-Modelle ausgeführt haben.

### Keyword-Datenbank

- Importiere bis zu 10.000 Keywords auf einmal, auch aus Excel. Filtere gespeicherte Ansichten nach Fragen, Suchabsicht oder gemessenen Suchfunktionen.

- Rufe Kennzahlen für bis zu 1.000 gespeicherte Keywords auf einmal ab. Für örtliches Suchvolumen gilt dieselbe Grenze. Fehlende Ortswerte bleiben leer.

- Du kannst Kennzahlen ab dem Abruf 30 Tage kostenlos wiederverwenden.

- Preisgrenzen gelten für alle Währungen, bis du eine auswählst. Das gilt auch für bestehende Regeln und Ansichten.

### Wettbewerb und Backlinks

- Du kannst leere Berichte ohne erneuten Kauf wiederverwenden und siehst gelieferte Treffer auch dann, wenn der Anbieter keine Gesamtzahl nennt.

- Die Heatmap zählt Subdomains der Wettbewerber mit. Deine Treffer zählen nur für dich. Unter „Nur du“ stehen dadurch eventuell weniger Keywords. Beste Positionen und Abstände können sich ändern. Frühere Tagessummen bleiben gleich.

- Für „Nur du“ brauchst du vollständige Listen aller gewählten Wettbewerber. REST und MCP nennen fehlende Listen. Eine lückenhafte Liste belegt keinen Verlust.

- Vergleiche bis zu 1.000 Domains auf einmal. Je Website siehst du deine letzten 20 Domains. Für bis zu 20 Vorschläge kannst du gespeicherte Daten kostenlos prüfen.

- Backlink-Alarme zählen jede verweisende Domain einmal. Eine kostenpflichtige Zusatzliste erfasst verspätet gemeldete Verluste. Ein fehlender Eintrag allein zählt nicht als Verlust.

- Dein Backlink-Zeitplan pausiert, wenn der Restbetrag für die nächste Bestellung nicht reicht. Offene Bestellungen zählen mit.

- Wähle für Backlink-Listen und Exporte einen früheren Tag. Die Verluste passen dann zu diesem Tag.

- Du kannst gespeicherte Links, verweisende Domains und Ankertexte der zweiten Quelle exportieren.

- **Daten holen** ordnet die Berichte nach Keywords, Backlinks und Wettbewerbern. Jede Zeile hat einen Preis, die Summe steht beim Knopf.
- Beim Öffnen der Backlinks sieht nichts mehr nach einem Abruf aus. Der Knopf nennt im Tooltip den Stand der Daten und markiert Teile, die nicht angekommen sind. Nur ein laufender Auftrag zeigt, dass Links geholt werden.

### Site Audit

- Nach einem Neustart bleiben bereits geprüfte Seiten und Wartezeiten erhalten. Fehlende Vergleichsseiten und ungeprüfte Sitemap-Einträge zählen nicht mehr als Behebung. JavaScript-Prüfungen speichern alle Seiten innerhalb des gewählten Limits.
- Die Websiteprüfung unterscheidet versteckte Überschriften, Artikelköpfe und Bildvarianten. Bekannte Linkfehler bleiben bei Teilprüfungen sichtbar. Klicks zählen ab der Startseite.
- Im Site Audit siehst du, wenn nach JavaScript Text oder Links verschwinden. Der Gerätevergleich berücksichtigt jetzt die Wörter im Haupttext und die einzelnen Datentypen. Unabhängige Angaben werden auch geprüft, wenn ein anderer Block unlesbar ist.
- **Was zuerst zählt** ordnet alle Befunde: Fehler vor Warnungen, dann nach Google-Klicks der betroffenen Seiten. Von jedem Befund kommst du mit einem Klick zu seinen Seiten, zur Lösung und zur Aufgabe im Action Center.
- Site Audit zeigt die [Struktur deiner Website](docs/public/de/site-audit.md#schwach-verlinkte-seiten-finden) nach Ordnern und Klicks von der Startseite und vergleicht zwei Crawls nach neuen, behobenen und unveränderten Befunden.
- Site Audit gleicht Hauptadressen und Sprachverweise aus Seitenkopf, Serverantwort und Sitemap ab. Unvollständige Sitemaps und ausgebliebene Antworten führen nicht mehr zu Meldungen über fehlende oder defekte Seiten.
- Der Site Audit beachtet robots.txt auch bei externen Links, lässt unklare Ergebnisse offen und prüft das Ziel von Weiterleitungen. In den Seitendetails siehst du Vorgaben für Suchmaschinen und die Messzeit externer Prüfungen. Die Antwortzeit zählt jetzt bis zum ersten Byte.
- Der Site Audit meldet Fehlerseiten, die mit Status 200 antworten, und führt leere Antworten (204) als Seiten auf.
- Im Site Audit siehst du ungeprüfte und bestandene Prüfungen getrennt. Mit Regelsatz 15 beginnt eine neue Vergleichsreihe. Ausgelassene Seiten und fehlgeschlagene Prüfungen zählen nicht als Behebung. Bei sehr vielen Bildern siehst du eine Mindestzahl.

- Prüfe bis zu 5.000 Seiten pro Durchlauf. Im Eigenbetrieb kann der Betreiber für deine Website bis zu 10.000 freigeben.

- Neue Läufe und Zeitpläne für bis zu 5.000 Seiten prüfen standardmäßig bis zu 500 Dateien. Bestehende Zeitpläne bleiben bis zur Bearbeitung unverändert. Bei ausgelassenen Prüfungen bleiben Dateifehler offen.

- Beobachte in der Search Console bis zu 50.000 Seiten im Google-Index. Google erlaubt je Property 2.000 Prüfungen am Tag.

- Prüfst du Subdomains, steht die Domain in Befunden, Seitendetails und Linkexporten.

- Zeitpläne halten gewählte Ordner, Sitemap oder Seitenliste ein. Ist die Auswahl nicht ausführbar, startet der Crawl nicht.

- Die Dateiprüfung meldet ohne weitere Abrufe auch leere Dateien, falsche Dateitypen, fehlende Angaben zum Speichern und langsame Antworten.

### Rankings und Local

- Wähle in Rankings 24 Monate und vergleiche gleich lange Zeiträume. REST und MCP erlauben bis zu 732 Tage. Die Diagramme markieren Google-Updates.

- Lege je Website Gerät, Ort und Suchtiefe für neue Keywords fest. Wähle zwischen 10 und 100 Treffern in Zehnerschritten.

- Übernimm die Keywords eines Geräts auf das andere: alle, eine Liste, einen Tag oder einzelne. Den Preis der ersten Messung siehst du, bevor du bestätigst.

- Die Knöpfe oben in Rankings und den anderen Bereichen bleiben an ihrem Platz, während Preise laden und Messungen laufen.

- Der Schutz vor gekürzten Trefferlisten kostet eine zusätzliche Ergebnisseite. Verschwindet ein Ranking, deckt der Höchstpreis eine mögliche Nachmessung ab. Du zahlst sie nur, wenn sie stattfindet.

- Vergleiche lokale Rankings im Web und in Google Maps auf einer Karte. In der Cloud zahlst du für gelieferte Punkte. Bei Connect zahlst du für jede vom Anbieter beantwortete Abfrage, auch bei unlesbarem Ergebnis.

### Content

- Nutze Seitenbewertungen und gespeicherte Suchergebnisse für Briefings. Gleiche Entwürfe kostenlos mit bestätigten Fakten ab. Für fehlende Seiten kannst du auch ohne Bewertung Weiterleitungen oder das Entfernen von Links planen.

### KI-Sichtbarkeit

- Für Google-KI-Antworten siehst du Klicks und Einblendungen aus der Search Console mit Verlauf, Vergleich und den häufigsten Seiten. Diese Anteile der Gesamtzahlen findest du auch in Site Audit, Content, Action Center, Exporten, REST, MCP und Chat.

- Um den KI-Zeitplan der Website zu ändern, brauchst du Verwaltungsrechte. Vor dem Hinzufügen siehst du, wie viele Fragen in den bestätigten Höchstbetrag passen.

- Einzelne KI-Antworten und der Prompt Explorer zählen auch mit deinem eigenen Anbieterkonto zum Budget.

- Vergleiche Nennungen und Quellen nach Assistent, Thema und Wettbewerber. Antworten aus Apps wählst du gesondert aus. Die Gemini-App ist nicht verfügbar, solange du eine deutsche Frage beobachtest.

### Berichte

- Teile Berichte mit deinem Logo per Link oder E-Mail. Über deinen Mailserver kannst du ein PDF anhängen. Ist es größer als 7 MB oder änderst du den Bericht vor dem Versand, geht nur der Link raus.

- Kunden können einem geteilten Bericht zustimmen oder bis zu drei Fragen stellen. Du siehst die Antwort neben dem Bericht und in den Benachrichtigungen.

- Mit Bearbeitungsrecht kannst du Berichte einplanen. Um Empfänger festzulegen oder sofort zu versenden, brauchst du Verwaltungsrechte.

- Gekaufte Backlinks erscheinen erst im Kundenbericht, wenn der Betreiber diese Nutzung freigibt.

- Gekaufte Rankings darfst du nur mit dem Kunden der Website teilen und nur, wenn der Anbieter es erlaubt. Bei gekauften Daten im Zeitraum gilt das auch für eigene Texte. Anonyme Links sind dann gesperrt.

- Abmeldelinks für Berichte und Alarme geben die Adresse des Empfängers nicht preis.

- Mit dem optionalen Kapitel **Erledigte Arbeit** zeigst du erledigte Aufgaben, nächste Schritte und gemessene Ergebnisse.

### Wissen

- Die App liest Dokumente und HTML-Dateien abgeschirmt ein. Aktualisiere sie zeitnah, damit dieser Schutz greift.

- Du kannst je Person und je Organisation sechs Dateien pro Minute einlesen. Nach fünf Sekunden endet das Einlesen einer Datei.

- Prüfe Text aus Seiten, PDFs oder Word-Dateien vor dem Speichern. Werte bis zu 500 Seiten auf einmal aus. Programme und Briefings nutzen bestätigte Fakten.

### Action Center und Agenten

- Du siehst Belege und erwarteten Nutzen, bevor du Aufgaben aus Daten auswählst. Weitere Hinweise zur gleichen Handlung auf einer Seite stehen in einer Aufgabe. Neue Messungen markieren Aufgaben zur Prüfung oder legen unberührte Aufgaben als nicht mehr nötig ab. Das zählt nicht als Erfolg.
- Für Keyword-Lücken braucht es Belege von deiner Website. Suchverluste brauchen vergleichbare Zeiträume. Vor dem Speichern siehst du, wenn geplante Prüfungen die Monatsgrenze überschreiten. Verweigert eine fremde Website die Prüfung, gilt der Link als nicht prüfbar.

- Der Plan öffnet sich standardmäßig in der Kanban-Ansicht. Du kannst zur Liste wechseln. Dein Browser merkt sich deine Wahl.

- Prüfe vorgeschlagene Änderungen vor der Freigabe für GitHub. Vergleiche je Aufgabe die Google-Klicks von bis zu 50 Seiten in den 28 Tagen vor und nach der Änderung.

- Auch nach 200 Schritten in einer Aufgabe kannst du eine offene Rückfrage beantworten. Offene Fragen verhindern die Abgabe. Gibst du ein Ergebnis zurück, stoppt die weitere Veröffentlichung.

- Als Betreiber kannst du den sofortigen Widerruf von GitHub-Zugriffen aktivieren.

- Nutze für Agenten dein eigenes KI-Konto oder ein lokales Modell. Für manuelle und geplante Läufe gilt derselbe Höchstbetrag je Lauf. Agentenläufe aus Guthaben sind noch nicht freigeschaltet.

- Agenten können für ihre Aufgabe Änderungen an vorhandenen Dateien im verbundenen GitHub-Projekt vorschlagen. Du prüfst einen ungetesteten Vorschlag je Lauf.

- Änderungen gehen auch in GitHub-Projekten live, die Squash oder Rebase verlangen.

### Suche

- Der Seitentitel steht am Ende des Pfads. Mit Strg+K oder ⌘K öffnest du die Suche rechts in der Kopfzeile. Du findest kostenlos Bereiche und Websites. Auf der geöffneten Website findest du auch Keywords, geprüfte Seiten, Aufgaben und Berichte.

- Die Website-Suche nimmt 2 bis 100 Zeichen an und liefert bis zu vier Treffer je Art. Die App zeigt bis zu neun Treffer. Je Sitzung sind fünf Anfragen pro Sekunde möglich.

- **Mit KI fragen** ist in der Suche immer der erste Eintrag. Ist der Chat aus, schalten Inhaber und Admins ihn direkt dort ein und ihre Frage geht weiter. Alle anderen lesen, wer helfen kann.

- Die Suche versteht Alltagswörter auf Deutsch und Englisch. Sie führt zu Reitern, Einstellungen und einzelnen Prüfungen im Site Audit. Ohne Treffer recherchierst du den Text als Keyword oder öffnest ihn als Domain.

- Dein privater Verlauf speichert je Website bis zu 20 geöffnete Treffer für 90 Tage. Die Suche zeigt die letzten vier. Du kannst einzelne Einträge oder alle löschen. Suchen über REST und MCP erscheinen dort nicht.

- Im Eigenbetrieb ist der private Chat anfangs aus. Es gelten höchstens 1 € je Gespräch und 20 € im Monat für die Organisation. In der Cloud ist der Chat noch nicht freigeschaltet.

- Chats verfallen 90 Tage nach der letzten Frage. Deine Organisation kann 30 oder 365 Tage wählen. Eine kürzere Frist gilt auch für bestehende Chats.

- Mit der Abmeldung endet der Zugriff des Chats auf die Website. Gekaufte Werte darf der Chat nur nutzen, wenn der Anbieter sie für Chat und MCP freigibt.

- Chats bleiben beim ursprünglichen Kunden. Auch ein leerer Chat verhindert, dass du die Domain der Website korrigierst.

- **Alle Treffer ansehen** öffnet alle Treffer in einer Leiste neben der Seite. Sie bleibt beim Seitenwechsel offen.

- Der [Website-Chat](docs/public/de/chat.md) beantwortet Fragen in derselben Leiste und nennt zu jeder Zahl die Seite dahinter. Inhaber und Admins schalten ihn unter **Module** ein. Betreiber können unter **Anbieter** ein lokales Modell einrichten.

### Konto und Organisation

- Blende Chat, Textvorschläge und Agenten in deinem Konto [nur für dich aus](docs/public/de/account.md#ki-funktionen-ausblenden). Andere Mitglieder behalten sie, und die KI-Sichtbarkeit bleibt.

- Nur der Inhaber darf Admins ernennen, ändern oder entfernen. Mit Bearbeitungsrecht kaufst du Daten im eigenen Budget. Zum endgültigen Löschen brauchst du Verwaltungsrechte.

- Im Archiv ruhen Einladungen. Aus offenen Einladungen verschwinden gelöschte Kunden und Websites sowie übergebene Websites. Für die übrigen Ziele gilt derselbe Link weiter.

- Blendest du ein Modul aus, ruhen Zeitpläne, Käufe und Agentenstarts. Öffentliche Links zu ausgeblendeten Berichten funktionieren dann nicht mehr.

- Zum Zurücksetzen deines Passworts gelten nur die drei neuesten Codes mit je zwölf Zeichen. Jeder gilt einmal für 24 Stunden. Änderst du dein Passwort, verfallen alle Codes und alle Sitzungen enden.

- Löschst du dein Konto, endet dein Recht, Websitebudgets zu ändern. Bestehende Grenzen und Rechte anderer bleiben erhalten.

- Beim Herunterladen von Organisationsexporten prüft die App deine Rechte und Websites erneut. Erstelle ältere Ausgaben- und Aktivitätsexporte nach dem Update neu.

- Vor dem Kauf siehst du, wer zahlt und was du kostenlos wiederverwenden kannst. Die Vorschau nennt den Höchstpreis und das knappste Budget. Bei einem Kontowechsel bleibt der ursprüngliche Zahler auf dem Beleg.

- Neue Monatsbudgets für Kunden und Websites zählen bisherige Ausgaben und Reservierungen mit. Für Connect zählt das Belegdatum.

- Legst du erstmals eine Tagesgrenze fest, zählen alle bisherigen Käufe deiner Organisation an diesem Tag mit.

- Bei Prüfungen und örtlichem Suchvolumen zählen auch Aufträge mit ausstehendem Beleg für die Ausgabengrenze.

- In den Monatsausgaben bleiben E-Mail-Adressen verborgen, die als Namen dienen.

- Über Polar kannst du ganze Eurobeträge von 5 bis 200 € aufladen. Unter Guthaben siehst du, wie viel du heute nutzen kannst. Du kannst Ausgaben nach aktuellem Kunden gruppieren.

- Lange Listen in Fenstern haben jetzt Seiten. Durch längere Formulare und Käufe gehst du Schritt für Schritt.

- Inhaber und Admins können Teammitgliedern erlauben, die Budgets einzelner Websites zu ändern.

### Betreiber

- Als Betreiber der Cloud brauchst du die Anmeldung in zwei Schritten, um den Zustand der Installation zu sehen.

- Abgelaufene Registrierungsanfragen kannst du nicht mehr freigeben.

- Prüfe Kosten und Marge je Vertriebsweg. Die Monatsgrenze für OpenRouter zählt Verkäufe in der Cloud und über Connect mit. Du kannst Anbieterkäufe für beide Vertriebswege gemeinsam anhalten.

- In der Cloud teilen sich Teams ohne anrechenbare Aufladung höchstens 10 % des OpenRouter-Monatsbudgets. Für offene und unbrauchbare Texte gilt eine eigene Tagesgrenze.

- Je Freigabe geht höchstens eine Erstattung an Polar. Lass echte Zahlungen in der Docker-Vorabversion aus. [Prüfe offene Erstattungen](docs/public/de/payments.md) aus 0.0.2 vor dem Update.

- Nach einer Zahlung über Polar gewährt die Adresse im Browser keinen Zugang mehr zum Kundenportal.

- Bei Agentenläufen wechseln sich die Organisationen ab. Du kannst 1 bis 8 gleichzeitige Läufe einstellen.

### Connect

- Mit [Connect](docs/public/de/connect.md) kannst du in 0.0.5 und 0.0.6 deine bisherigen Angebote weiter nutzen. Neue Produkte müssen beide Seiten unterstützen.

- Connect zeigt dir den Höchstpreis für verfügbare Werkzeuge. Firmentexte und Antworten auf Bewertungen kannst du noch nicht aus Guthaben bezahlen. Auch der E-Mail-Versand über Connect ist noch nicht freigeschaltet.

- Connect prüft die Verbindung vor dem Versand erneut. Widerrufene Kaufrechte gelten auch für noch offene Textanfragen.

- Connect berechnet gespeicherte Rechercheergebnisse, auch gültige leere Listen. Den Preis für eine leere Liste siehst du vorab. Unlesbare Rechercheantworten kosten in der Cloud und über Connect nichts.

- Nach 20 unbrauchbaren oder nicht abgeholten Antworten am Tag pausiert Connect KI-Messungen und Werkzeuge für diesen Zahler bis Mitternacht UTC. Antworten aus Apps zählen mit. Es zählen nur Antworten, für die der Anbieter Kosten bis zum Höchstpreis berechnet.

- Antworten über dem Höchstpreis bleiben kostenlos. Nach 20 an einem Tag pausiert Connect Käufe nur auf dieser Verbindung bis Mitternacht UTC.

### API und MCP

- Bestehende Leseschlüssel für eine Website funktionieren weiter. Neue kannst du nicht mehr anlegen. Nutze dafür eine Verbindung mit Leserecht.

- Als Inhaber bestimmst du, auf welche Kunden und Websites eine Verbindung zugreift. Ihr Budget gilt weiter nur für die bestätigten Websites.

- Für Organisationsdaten braucht ein Programm Leserecht für das Team und Zugriff auf die ganze Organisation. Einzeln ausgewählte Websites reichen nicht aus.

- Im Eigenbetrieb muss ein Admin den Lesezugriff und den Kauf von SEO-Daten für Programme je Anbieterkonto freigeben. Die Freigabe lässt sich jederzeit widerrufen.

- Für Agentenläufe, Firmentexte und Antworten auf Bewertungen brauchen Programme eine gespeicherte Vorschau, Kaufrecht und ein Ausgabenmandat des Inhabers. Für Läufe brauchen sie außerdem das Recht zum Starten.

- Jeder kostenpflichtige Lauf im Zeitplan eines Programms zählt als ein Kauf. Wiederhergestellte Zeitpläne bleiben pausiert, bis du den Preis erneut bestätigst.

- Für Aufgaben aus Keyword-Lücken braucht dein Programm Schreibrechte für Wettbewerber und das Action Center.

- Ein Programm darf eine Domainprüfung in der Auftragsliste nur stoppen, wenn es in diesem Bereich Prüfungen starten darf.

- Nach einer Wartezeit prüft die App die Rechte erneut, bevor ein Programm Website-Einstellungen speichert, die Verbindung trennt oder Agenten pausiert. Das Programm sieht nur Aktivitäten auf Websites, auf die es noch Zugriff hat.

- Bei einer unbekannten Kennung auf der Website erhältst du jetzt einen Fehler statt einer leeren Liste. REST-Fehler folgen RFC 9457 und enthalten einen Code und eine Referenz.

- Läuft dieselbe KI-Frage schon, erhältst du beim Bestätigen des Kaufs einen Konflikt (409).

- Fehlt eine KI-Antwort, melden REST und MCP den Quellenverweis jetzt als unbekannt.

- Die Domainvorschau nennt getrennte Preise für Anzeigen-Keywords und verlorene Keywords. Fragst du über Connect nur verlorene Keywords an, erhältst du den Fehler 409. Bei gemischten Anfragen nennt die Vorschau die ausgelassene Liste. Du zahlst dafür nichts.

- MCP kennzeichnet Namen von Organisationen, Verbindungen und Modellen als fremden Text. Das gilt auch für Assistentenkennungen aus Modellnamen und für Zeitpläne und Keyword-Treffer in Fehlermeldungen.

- Kostenfelder sind immer vorhanden. Ohne Kaufrecht in diesem Bereich sind sie `null`.

- Programme können lokale Messungen planen, ändern, anhalten und fortsetzen, eigene Modelle fragen und gespeicherte KI-Antworten samt Quellen vollständig lesen.

- Berechne Monatskosten je Kunde, blättere durch alle Suchtreffer, filtere Aufträge nach deiner Verbindung und lade den Auditbericht als Markdown.

### Installation und Updates

- **Sicherheitsupdate:** Diese Version nutzt Node.js 24.24.0 und Hono 5.0.6. Wir empfehlen allen Installationen das Update.

- Unter Windows, macOS und Linux kannst du [installieren oder aktualisieren](docs/public/de/installation.md). Für die Installation aus dem Quellcode brauchst du Git, Corepack und Node.js 24 ab Version 24.15. Docker muss lokal mit Linux-Containern auf AMD64 und Compose laufen.

- Neue Online-Installationen senden beim Tippen standardmäßig Suchbegriff, Land und Sprache für kostenlose Vorschläge an Google. Updates behalten deine Einstellung bei.

- Neue Online-Installationen können öffentliche Websites ohne Kontaktadresse prüfen. Fehlt die Abschirmung, bleiben diese Prüfungen ausgeschaltet.

- Docker verschlüsselt tägliche Sicherungen und prüft jede durch Wiederherstellen. Verwahre den Schlüssel getrennt. Lege eine Kopie der Sicherung auf einem anderen Gerät ab.

- Signierte Updates prüfen den freien Speicher und eine Sicherung vor dem Versionswechsel. Hast du Dienstdateien geändert, hält das Update an. Ein unterbrochenes Update kannst du fortsetzen.

- Nach dem Wiederherstellen bleibt der Betrag für einen gestoppten Agentenlauf ohne Beleg im Budget reserviert.
