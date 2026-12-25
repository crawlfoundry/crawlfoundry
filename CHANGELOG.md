# Changelog

Crawl Foundry has no released version yet. The first one contains what is listed here. Die deutsche Fassung steht [weiter unten](#unveröffentlicht).

## Unreleased

### Site audit

- Crawl up to 5,000 pages of a website, or up to 10,000 with the operator's approval. Start from the homepage, the sitemap, a list of URLs or exported HTML files. [Audit a website](docs/public/site-audit.md).
- The crawler follows robots.txt and slows down when the website asks for it. It can include subdomains.
- Pages are requested as a mobile browser, as Google does. The report names what differs on desktop.
- An optional service renders pages with JavaScript and compares them with the original HTML. Another one measures Core Web Vitals. [JavaScript rendering](docs/public/renderer.md).
- Beside titles, status codes and canonicals, an audit checks structured data, language versions, security headers, redirects and links to other websites. It lists weakly linked pages and suggests where a link could come from.
- Two crawls compare only what both measured under the same conditions. A check that is new never shows up as a new problem.
- Turn a finding into a work package. A recheck shows whether the correction worked.

### Keywords and rankings

- Research keywords from Google suggestions, Search Console, saved keywords and the audit for free. Metrics, related terms and competitor keywords are bought one by one. A purchase of related terms covers up to 100 keywords and names those it leaves out. You see its progress, its result and what was charged. AI questions are currently not available in a Docker installation. [Keyword research](docs/public/keyword-discovery.md).
- Organize saved keywords with lists, smart lists, tags and statuses, as a table, matrix or board. One import takes up to 10,000 keywords.
- Filter saved keywords by position, volume, potential, difficulty, CPC, competition, change to the previous month, intent, priority and topic. You see how your keywords spread over each figure and how many match before you apply the filter, and saved views keep it.
- Measure rankings once or on a schedule, for a country or a single place. See positions, visibility, pages, competitors and special search results. A running measurement counts the checked keywords, and one late result no longer holds back the others. [Measure rankings](docs/public/rankings.md).
- Measure how a website ranks across a city and look at the result on a map. [Local rankings](docs/public/area-tracking.md).
- A ranking that suddenly disappears is measured a second time before it counts as lost. Until then you keep seeing the last position with a note. The possible second measurement is part of the price you confirm and is only charged when it happens. If the money covers only the first one, a schedule runs without the second instead of stopping.
- Google sometimes delivers shortened result lists. Every ranking measurement is ordered with protection against them, which costs one more result page. Measurements that this saves are charged at the normal price.
- Choose the depth of a measurement in steps of ten, from the top 10 to the top 100. The price preview lists measurement, protection and possible second measurement.
- Add keywords your website already ranks for from the **Suggestions** in the rankings. Reading them is free.
- If Google searched for something else than your keyword, the keyword shows it. A result whose address cannot be published keeps its place and shows only the website.
- Large local measurements finish much faster because several lookups run at once. If a receipt is missing, the measurement still delivers all other points, and the costs page shows the open part separately.
- Choose a town or region in the keyword database and in keyword research to see its search volume and cost per click next to the national figures. One request covers up to 1,000 keywords at one price, stored values are free for 30 days, and a missing local figure is never replaced by the national one. CSV exports carry the figures of the chosen place.
- Bought figures of keywords with a place are marked as national, and exports name what the figures cover. Sums of saved keywords can drop because keywords with a place no longer add a national figure.
- Local rankings also shows where around your business it appears in Google Maps, with its history and a comparison with other businesses. Before you buy, you see the items, who pays and the maximum. With your own provider account, the exact cost in USD is shown per check, in total and on the button.

### Domains, backlinks and AI visibility

- Look up any domain with estimated traffic, keywords, competitors, keyword gap and history. A figure that counts keywords opens the list behind it. [Domain overview](docs/public/domain-overview.md).
- Check any domain, brand or question under **Tools** without adding a website: backlinks, AI answers, brand and single prompts. You see the maximum price first and pay only for what arrives. Take over a domain into a website later: its link lists come along for free and stay readable, even without the check. Lists of any length can be exported completely. [Check any domain](docs/public/tools.md).
- Check backlinks weekly or monthly and get alerted when important domains no longer link to you.
- Websites of the same client share bought market data. A section that is still up to date is not bought again. A website with and without www. counts as the same domain, also for regular backlink checks, agents and the Action Center.
- Ask several AI models the same question and compare answers and sources. One schedule per website measures all tracked questions with all chosen providers, with one approval, a maximum per run, per month and in total until its end date and one entry in the job list. If answers from a provider are not on sale, a schedule measures the others and reserves money only for them. As soon as they are back on sale, it measures everything without a new approval. [AI visibility](docs/public/visibility.md).
- Websites of the same client share bought market data. A section that is still up to date is not bought again. A website with and without www. counts as the same domain.
- Ask several AI systems the same question in the prompt explorer and see who is named and which websites the answers rely on. The same question opens for free for 7 days, and questions from the previous explorer stay readable. One schedule per website measures all tracked questions with all chosen providers, with one approval, a maximum per run, per month and in total until its end date and one entry in the job list. If answers from a provider are not on sale, a schedule measures the others and reserves money only for them. As soon as they are back on sale, it measures everything without a new approval. [AI visibility](docs/public/visibility.md).
- Websites of the same client share bought market data. A section that is still up to date is not bought again. A website with and without www. counts as the same domain.
- Ask several AI systems the same question in the prompt explorer and see who is named and which websites the answers rely on. The same question opens for free for 7 days, and questions from the previous explorer stay readable. One schedule per website measures all tracked questions with all chosen providers, with one approval, a maximum per run, per month and in total until its end date and one entry in the job list. If answers from a provider are not on sale, a schedule measures the others and reserves money only for them. As soon as they are back on sale, it measures everything without a new approval. [AI visibility](docs/public/visibility.md).
- If a due schedule for a single AI question cannot start, it keeps its remaining runs and tries again on its next regular date without holding up the schedules of other customers.
- See in the website overview whether AI assistants mention you and how many visitors come from ChatGPT, Perplexity, Claude and others. [AI visibility](docs/public/visibility.md#in-the-overview).
- AI schedules can also ask the ChatGPT and Gemini apps and show what people read there. You choose them yourself, they are never selected in advance. A run shows which answers are ordered and which still wait. The Gemini app is not available for German questions yet.
- AI citations shows which pages and websites AI answers name as sources, how often, and for which questions. Take over a frequently named website as a competitor from the same place, and export answers and citations as a file. [AI visibility](docs/public/visibility.md).
- Share of voice compares how often answers name you and your competitors. Answers from apps, from Google Search and from AI models are counted separately and never added up, in the app and in shared reports.
- Agents can read mentions over time and AI citations through two MCP tools.
- Look at one folder, page or host name of a domain in the domain overview and in backlinks. The saved lists are filtered for free, the page says how much of them it covers, and exports hold the same part. [Domain overview](docs/public/domain-overview.md).
- Keyword lists no longer fail when a single result points to a page that is not stored, such as a login page. The keyword keeps its position and values, its address is shown as shortened. Such lists are now delivered and charged as usual, never more than the amount you confirmed.
- A backlink that is only missing from the latest list no longer counts as lost, and keywords are compared only between lists chosen the same way.

### Visitors, Google Search and reports

- Use the built-in visitor tracking or connect Umami, Google Analytics, Matomo, Plausible or Cloudflare Web Analytics. Connect Search Console with your Google account.
- Monitor up to 50,000 pages of a website in the Google index, free through your Search Console. You see which pages are indexed, why others are not, and which dropped out or were added. Google allows 2,000 checks per property and day, so a full round over 50,000 pages takes about a month. An alert tells you when pages drop out of the index.
- Compare periods from 7 days to 16 months. Every page uses the same steps. [Periods](docs/public/periods.md).
- Create client reports with your own branding, send them by email once or regularly, or share a link that can expire and carry a password.
- Export keywords, rankings and backlinks as PDF, Excel or CSV. [Export data](docs/public/market-export.md).

### Agents

- Start an agent right from a card or from the agent list. You see the model and the maximum price first, and the card tells you when a result waits for you.
- Agents use the current models of OpenRouter. The operator lets new models take a short test for a confirmed maximum, and those that pass replace older ones. [Models of the agents](docs/public/agent-key.md).
- Set up a team of agents with a monthly cost limit. The text about your company fills itself from your last site audit, for at most 2 cents. In the Cloud you start it with a click, and your balance pays only for a usable text. The cost counts toward your spending and is part of the spending report. You can change it or add another page, a document or your own words. It counts as confirmed when you start the team.
- The Action Center shows every task from the finding to the live change. You approve results before anything is published.
- Connect GitHub to see changes before and after. One approval opens a pull request for you to merge or, if you allow it, also merges the change. Agents can also change JSON files below `content`. A task is completed only when the change was found on the website. If Vercel protects your previews, enter its key in the settings under GitHub, so changes can still go live. An organization can work with several GitHub accounts. A customer shares a project through a link and needs no account here. The operator turns this on with one command. [Changes through GitHub](docs/public/repository-read.md).
- Impact compares the clicks on changed pages 28 days before and 28 days after each change.
- Let agents work on your own computer with your own AI account, or use a model on your own hardware. [Your computer or server](docs/public/external-agent.md).

### Purchases and schedules

- Every purchase shows its maximum price first, rounded up to the cent. An order names what was delivered and what is missing, and fetches only the missing part.
- In the Cloud, pay for keyword figures, search results, rankings, keyword research, domain data, backlinks and local checks from your balance. You see the maximum price before every purchase and pay only for what was delivered. [Spending](docs/public/spending.md).
- Top up the balance yourself through Polar or Stripe once the operator has set up a provider. See whether the money has arrived and request a refund of what you have not used. [Top up the balance](docs/public/payments.md).
- Schedules have a maximum per run and per month and can end on a date. They report lost positions, lost visibility, a lower score and new errors.
- Newly added balance counts in the price preview of AI visibility at once.
- In the Cloud, keyword research and local rankings appear in the spending report under their website as soon as their price is reserved, and as running until they are charged. The activity lists them too. Sums stay the same. The course of the month beside the monthly limit no longer disappears after such a purchase, also on your own server. The limit always counted them. [Spending](docs/public/spending.md).
- The first daily limit counts everything the organization already bought that day. Keyword research, local rankings, AI visibility, agents, domain checks and texts about the company were missing, so on that first day more could be bought than the limit allowed. Limits you have already set stay as they are. [Limits and client billing](docs/public/billing-report.md).
- Orders wait during an outage or a restart and then continue.
- When the server restarts, it first waits for keyword, domain and backlink data it has already ordered from the supplier and stores it.

### Organizations and accounts

- Create an account with an email address, a password and a code from an email. Enter your first website and its audit starts on the same page. Reset a forgotten password yourself.
- Protect your account with a code from an authenticator app and eight spare codes. [Second step](docs/public/account.md#second-step).
- Operators decide whether everybody may sign up. Without a mail server they approve every account. [Let people sign up](docs/public/installation.md#let-people-sign-up).
- Manage several clients and their websites in one organization. Give people access to single websites and [transfer a website](docs/public/site-transfer.md) to another organization.
- Archive a website, a client or a whole organization and everything stays readable without new costs. Deleted items go to the trash and can be restored. Nothing is deleted for good for now. Delete your own account in your profile. [Archive and delete](docs/public/closing.md).
- Set how much each member may spend per month, and limits per client and website. [Spending per member](docs/public/spending.md).
- See your sessions one by one, end them and change your email address yourself. [Your account](docs/public/account.md).
- Invite people with or without an account and choose what they may do on which websites. Only the owner decides about admins, so admins cannot remove each other. Admins do everything else, including adding websites and switching modules. People who may edit buy data within their own allowance. Sending reports and deleting for good need the right to manage. [Invite people](docs/public/account.md#invite-people).
- Operators see all accounts of the installation, invite and block people and send password links. [Managing people](docs/public/users.md).

### API and MCP

- Read results through REST and MCP, with OAuth or a key for one website. This access is read-only and cannot buy anything. [Connect programs](docs/public/mcp.md).
- Refused requests answer with problem details according to RFC 9457, a stable code and a reference. [Errors](docs/public/errors.md).

### Self-hosting

- Install with one Docker command. PostgreSQL is the only database. [Install and operate](docs/public/installation.md).
- Connect your own accounts for SEO data and AI models in the admin area, with daily and monthly limits. [Data providers](docs/public/providers.md).
- Keyword research runs in the market service. Free Google suggestions start without a data account, bought data follows once your account is saved.
- Connect a self-hosted installation once and buy SEO data and AI answers from your balance at Crawl Foundry, without an account at a data provider. Set limits per installation and organization, see every purchase and switch back to your own key at any time. A purchase Crawl Foundry cannot accept ends without charge and names the reason. [Connect](docs/public/connect.md).
- Released versions are signed. An update creates and tests a backup first. [Signed updates](docs/public/update-policy.md) and [restoring a backup](docs/public/recovery.md).
- The interface and the guides are available in English and German.

## Unveröffentlicht

### Site Audit

- Prüfe bis zu 5.000 Seiten einer Website, mit Freigabe des Betreibers bis zu 10.000. Starte bei der Startseite, der Sitemap, einer URL-Liste oder exportierten HTML-Dateien. [Eine Website prüfen](docs/public/de/site-audit.md).
- Der Crawler beachtet robots.txt und wird langsamer, wenn die Website darum bittet. Subdomains lassen sich einschließen.
- Seiten werden wie bei Google als mobiler Browser abgerufen. Der Bericht nennt, was auf dem Desktop abweicht.
- Ein optionaler Dienst rendert Seiten mit JavaScript und vergleicht sie mit dem ursprünglichen HTML. Ein weiterer misst Core Web Vitals. [JavaScript-Rendering](docs/public/de/renderer.md).
- Neben Titeln, Statuscodes und Canonicals prüft ein Audit strukturierte Daten, Sprachversionen, Sicherheits-Header, Weiterleitungen und Links zu anderen Websites. Es listet schwach verlinkte Seiten und schlägt vor, woher ein Link kommen könnte.
- Zwei Crawls vergleichen nur, was beide unter gleichen Bedingungen gemessen haben. Eine neue Prüfung erscheint nie als neues Problem.
- Mach aus einem Befund ein Arbeitspaket. Eine Nachprüfung zeigt, ob die Korrektur gewirkt hat.

### Keywords und Rankings

- Finde Keywords kostenlos aus Google-Vorschlägen, Search Console, gespeicherten Keywords und dem Audit. Kennzahlen, verwandte Begriffe und Keywords von Wettbewerbern kaufst du einzeln dazu. Ein Kauf verwandter Begriffe nimmt bis zu 100 Keywords und nennt die, die außen vor bleiben. Du siehst Fortschritt, Ergebnis und was berechnet wurde. KI-Fragen gibt es in der Docker-Installation derzeit nicht. [Keyword-Recherche](docs/public/de/keyword-discovery.md).
- Ordne gespeicherte Keywords mit Listen, smarten Listen, Tags und Status, als Tabelle, Matrix oder Board. Ein Import fasst bis zu 10.000 Keywords.
- Filtere gespeicherte Keywords nach Position, Volumen, Potenzial, Schwierigkeit, CPC, Wettbewerb, Veränderung zum Vormonat, Intention, Priorität und Thema. Du siehst, wie sich deine Keywords auf jeden Wert verteilen und wie viele passen, schon vor dem Anwenden. Gespeicherte Ansichten behalten den Filter.
- Miss Rankings einmalig oder nach Zeitplan, für ein Land oder einen einzelnen Ort. Du siehst Positionen, Sichtbarkeit, Seiten, Wettbewerber und besondere Suchergebnisse. Eine laufende Messung zählt die geprüften Keywords, und ein verspätetes Ergebnis hält die anderen nicht mehr auf. [Rankings messen](docs/public/de/rankings.md).
- Miss, wie eine Website in einer ganzen Stadt rankt, und sieh dir das Ergebnis auf einer Karte an. [Lokale Rankings](docs/public/de/area-tracking.md).
- Verschwindet ein Ranking plötzlich, wird es ein zweites Mal gemessen, bevor es als verloren gilt. Bis dahin siehst du die letzte Position mit einem Hinweis. Die mögliche zweite Messung steckt im bestätigten Preis und wird nur berechnet, wenn sie stattfindet. Reicht das Geld nur für die erste, läuft ein Zeitplan ohne die zweite, statt auszufallen.
- Google liefert manchmal gekürzte Ergebnislisten. Jede Ranking-Messung wird mit einem Schutz davor bestellt, der eine Ergebnisseite mehr kostet. Dadurch gerettete Messungen werden normal berechnet.
- Wähle die Tiefe einer Messung in Zehnerschritten, von den Top 10 bis zu den Top 100. Die Kaufvorschau nennt Messung, Schutz und mögliche zweite Messung.
- Nimm Keywords, für die deine Website schon rankt, über die **Vorschläge** in die Rankings auf. Das Ansehen ist kostenlos.
- Hat Google nach etwas anderem als deinem Keyword gesucht, steht das beim Keyword. Ein Treffer, dessen Adresse nicht veröffentlicht werden darf, behält seinen Platz und zeigt nur die Website.
- Große lokale Messungen werden deutlich schneller fertig, weil mehrere Abfragen gleichzeitig laufen. Fehlt ein Beleg, liefert die Messung alle übrigen Punkte, und unter „Kosten“ steht der offene Teil getrennt.
- Wähle in der Keyword-Datenbank und der Keyword-Recherche eine Stadt oder Region und sieh Suchvolumen und Klickpreis neben den nationalen Werten. Ein Abruf umfasst bis zu 1.000 Keywords zu einem Preis, vorhandene Werte sind 30 Tage kostenlos, und ein fehlender lokaler Wert wird nie durch den nationalen ersetzt. CSV-Exporte enthalten die Werte des gewählten Orts.
- Gekaufte Kennzahlen von Keywords mit Ort sind als national gekennzeichnet, und Exporte nennen, wofür die Werte gelten. Summen gespeicherter Keywords können sinken, weil Keywords mit Ort keinen nationalen Wert mehr beisteuern.
- „Lokale Rankings“ zeigt auch, an welchen Orten rund um dein Unternehmen es in Google Maps erscheint, mit Verlauf und Vergleich zu anderen Unternehmen. Vor dem Kauf siehst du Posten, Zahler und Höchstbetrag. Mit eigenem Anbieterkonto stehen je Termin, insgesamt und im Knopf die genauen Kosten in USD.

### Domains, Backlinks und KI-Sichtbarkeit

- Sieh dir jede Domain mit geschätzten Besuchen, Keywords, Wettbewerbern, Keyword-Lücke und Verlauf an. Eine Zahl, die Keywords zählt, öffnet die Liste dahinter. [Domain-Übersicht](docs/public/de/domain-overview.md).
- Prüfe unter **Werkzeuge** jede Domain, Marke oder Frage, ohne eine Website anzulegen: Backlinks, KI-Antworten, Marke und einzelne Prompts. Du siehst vorher den Höchstpreis und zahlst nur, was ankommt. Eine Domain kannst du später in eine Website übernehmen. Ihre Linklisten kommen kostenlos mit und bleiben lesbar, auch ohne die Prüfung. Listen jeder Länge lassen sich vollständig exportieren. [Jede Domain prüfen](docs/public/de/tools.md).
- Prüfe Backlinks wöchentlich oder monatlich und lass dir melden, wenn wichtige Domains nicht mehr auf dich verlinken.
- Websites desselben Kunden teilen sich gekaufte Marktdaten. Ein Bereich, der noch aktuell ist, wird nicht erneut gekauft. Eine Website mit und ohne www. zählt als dieselbe Domain, auch bei regelmäßigen Backlink-Prüfungen, für Agenten und im Action Center.
- Stelle mehreren KI-Modellen dieselbe Frage und vergleiche Antworten und Quellen. Ein Zeitplan je Website misst alle beobachteten Fragen bei allen gewählten Anbietern, mit einer Zustimmung, einem Höchstbetrag je Lauf, im Monat und insgesamt bis zum Ende und einem Eintrag in der Auftragsliste. Ist der Verkauf eines Anbieters gesperrt, misst ein Zeitplan die anderen und reserviert nur für sie Geld. Sobald der Verkauf wieder offen ist, misst er ohne neue Zustimmung wieder alles. [KI-Sichtbarkeit](docs/public/de/visibility.md).
- Websites desselben Kunden teilen sich gekaufte Marktdaten. Ein Bereich, der noch aktuell ist, wird nicht erneut gekauft. Eine Website mit und ohne www. zählt als dieselbe Domain.
- Stelle im Prompt Explorer mehreren KI-Systemen dieselbe Frage und sieh, wer genannt wird und auf welche Websites sich die Antworten stützen. Dieselbe Frage öffnet 7 Tage lang kostenlos, und Fragen aus dem bisherigen Explorer bleiben lesbar. Ein Zeitplan je Website misst alle beobachteten Fragen bei allen gewählten Anbietern, mit einer Zustimmung, einem Höchstbetrag je Lauf, im Monat und insgesamt bis zum Ende und einem Eintrag in der Auftragsliste. Ist der Verkauf eines Anbieters gesperrt, misst ein Zeitplan die anderen und reserviert nur für sie Geld. Sobald der Verkauf wieder offen ist, misst er ohne neue Zustimmung wieder alles. [KI-Sichtbarkeit](docs/public/de/visibility.md).
- Websites desselben Kunden teilen sich gekaufte Marktdaten. Ein Bereich, der noch aktuell ist, wird nicht erneut gekauft. Eine Website mit und ohne www. zählt als dieselbe Domain.
- Stelle im Prompt Explorer mehreren KI-Systemen dieselbe Frage und sieh, wer genannt wird und auf welche Websites sich die Antworten stützen. Dieselbe Frage öffnet 7 Tage lang kostenlos, und Fragen aus dem bisherigen Explorer bleiben lesbar. Ein Zeitplan je Website misst alle beobachteten Fragen bei allen gewählten Anbietern, mit einer Zustimmung, einem Höchstbetrag je Lauf, im Monat und insgesamt bis zum Ende und einem Eintrag in der Auftragsliste. Ist der Verkauf eines Anbieters gesperrt, misst ein Zeitplan die anderen und reserviert nur für sie Geld. Sobald der Verkauf wieder offen ist, misst er ohne neue Zustimmung wieder alles. [KI-Sichtbarkeit](docs/public/de/visibility.md).
- Kann ein fälliger Zeitplan für eine einzelne KI-Frage nicht starten, behält er seine übrigen Läufe und versucht es zum nächsten regulären Termin wieder, ohne die Zeitpläne anderer Kunden aufzuhalten.
- Sieh in der Übersicht, ob KI-Assistenten dich nennen und wie viele Besucher von ChatGPT, Perplexity, Claude und anderen kommen. [KI-Sichtbarkeit](docs/public/de/visibility.md#in-der-übersicht).
- KI-Zeitpläne können auch die Apps von ChatGPT und Gemini fragen und zeigen, was Menschen dort lesen. Du wählst sie selbst aus, vorausgewählt sind sie nie. Ein Lauf zeigt, welche Antworten bestellt sind und welche noch warten. Für deutsche Fragen gibt es die Gemini-App noch nicht.
- „KI-Zitate“ zeigt, welche Seiten und Websites KI-Antworten als Quelle nennen, wie oft und bei welchen Fragen. Eine oft genannte Website übernimmst du dort direkt als Wettbewerber, und Antworten und Zitate lassen sich als Datei exportieren. [KI-Sichtbarkeit](docs/public/de/visibility.md).
- Der Share of Voice vergleicht, wie oft Antworten dich und deine Wettbewerber nennen. Antworten aus Apps, aus der Google-Suche und von KI-Modellen zählen getrennt und werden nie addiert, in der App und in geteilten Berichten.
- Agenten lesen Nennungen im Zeitverlauf und KI-Zitate über zwei MCP-Werkzeuge.
- Sieh dir einen Ordner, eine Seite oder einen Hostnamen einer Domain in der Domain-Übersicht und bei den Backlinks an. Die gespeicherten Listen werden kostenlos gefiltert, die Seite nennt den Umfang, und Exporte enthalten denselben Teil. [Domain-Übersicht](docs/public/de/domain-overview.md).
- Keywordlisten scheitern nicht mehr, wenn ein einzelner Treffer auf eine Seite zeigt, die nicht gespeichert wird, etwa eine Anmeldeseite. Das Keyword behält Platz und Werte, die Adresse steht als gekürzt da. Solche Listen werden jetzt geliefert und normal berechnet, nie über dem bestätigten Betrag.
- Ein Backlink, der nur in der neuesten Liste fehlt, gilt nicht mehr als verloren, und Keywords werden nur zwischen gleich ausgewählten Listen verglichen.

### Besucher, Google-Suche und Berichte

- Nutze die eingebaute Besuchermessung oder verbinde Umami, Google Analytics, Matomo, Plausible oder Cloudflare Web Analytics. Die Search Console verbindest du mit deinem Google-Konto.
- Überwache bis zu 50.000 Seiten einer Website im Google-Index, kostenlos über deine Search Console. Du siehst, welche Seiten im Index sind, warum andere fehlen und welche herausgefallen oder neu dabei sind. Google erlaubt 2.000 Prüfungen je Property und Tag, ein voller Durchgang über 50.000 Seiten dauert deshalb etwa einen Monat. Ein Hinweis meldet sich, wenn Seiten aus dem Index fallen.
- Vergleiche Zeiträume von 7 Tagen bis 16 Monaten. Jede Seite nutzt dieselben Stufen. [Zeiträume](docs/public/de/periods.md).
- Erstelle Kundenberichte mit eigenem Branding, verschicke sie einmalig oder regelmäßig per E-Mail oder teile einen Link, der ablaufen und ein Passwort tragen kann.
- Exportiere Keywords, Rankings und Backlinks als PDF, Excel oder CSV. [Daten exportieren](docs/public/de/market-export.md).

### Agenten

- Starte einen Agenten direkt auf der Karte oder in der Agentenliste. Du siehst vorher Modell und Höchstpreis, und die Karte sagt dir, wenn ein Ergebnis auf dich wartet.
- Agenten nutzen die aktuellen Modelle von OpenRouter. Der Betreiber lässt neue Modelle für einen bestätigten Höchstbetrag kurz testen, und bestandene ersetzen ältere. [Modelle der Agenten](docs/public/de/agent-key.md).
- Richte ein Team aus Agenten mit monatlichem Kostenrahmen ein. Der Text über deine Firma füllt sich aus deinem letzten Site Audit von allein, für höchstens 2 Cent. In der Cloud startest du ihn mit einem Klick, und dein Guthaben zahlt nur für einen brauchbaren Text. Die Kosten zählen zu deinen Ausgaben und stehen im Ausgabenbericht. Du kannst ihn ändern oder eine weitere Seite, eine Unterlage oder eigene Worte ergänzen. Mit dem Start des Teams gilt er als bestätigt.
- Das Action Center zeigt jede Aufgabe vom Befund bis zur Änderung auf der Website. Du gibst Ergebnisse frei, bevor etwas veröffentlicht wird.
- Verbinde GitHub, um Änderungen vorher und nachher zu sehen. Eine Freigabe öffnet einen Pull Request, den du selbst zusammenführst, oder führt die Änderung auch zusammen, wenn du das erlaubst. Agenten können auch JSON-Dateien unterhalb von `content` ändern. Erledigt ist eine Aufgabe erst, wenn die Änderung auf der Website gefunden wurde. Schützt Vercel deine Vorschauen, trägst du den Schlüssel in den Einstellungen unter GitHub ein, damit Änderungen weiter live gehen können. Eine Organisation kann mit mehreren GitHub-Konten arbeiten. Ein Kunde gibt sein Projekt über einen Link frei und braucht hier kein Konto. Der Betreiber schaltet das mit einem Befehl ein. [Änderungen über GitHub](docs/public/de/repository-read.md).
- Die Wirkung vergleicht die Klicks auf geänderte Seiten 28 Tage vor und 28 Tage nach jeder Änderung.
- Lass Agenten auf deinem Computer mit deinem eigenen KI-Konto arbeiten oder nutze ein Modell auf eigener Hardware. [Eigener Computer oder Server](docs/public/de/external-agent.md).

### Käufe und Zeitpläne

- Jeder Kauf zeigt zuerst seinen Höchstpreis, auf den Cent aufgerundet. Ein Auftrag nennt, was geliefert wurde und was fehlt, und holt nur das Fehlende nach.
- In der Cloud bezahlst du Keyword-Kennzahlen, Suchergebnisse, Rankings, Keyword-Recherche, Domaindaten, Backlinks und lokale Messungen aus deinem Guthaben. Vor jedem Kauf siehst du den Höchstpreis, berechnet wird nur, was geliefert wurde.
- Lade Guthaben selbst über Polar oder Stripe auf, sobald der Betreiber einen Anbieter eingerichtet hat. Du siehst, ob das Geld angekommen ist, und kannst eine Erstattung für Unbenutztes anfragen. [Guthaben aufladen](docs/public/de/payments.md).
- Zeitpläne haben eine Obergrenze je Lauf und je Monat und können an einem Datum enden. Sie melden verlorene Plätze, verlorene Sichtbarkeit, eine gefallene Bewertung und neue Fehler.
- Neu aufgeladenes Guthaben zählt in der Preisvorschau der KI-Sichtbarkeit sofort.
- In der Cloud stehen Keyword-Recherche und lokale Rankings unter ihrer Website in den Ausgaben, sobald ihr Preis reserviert ist, und bis zur Abrechnung als laufend. Auch die Aktivität führt sie auf. Die Summen bleiben gleich. Der Monatsverlauf zum Monatslimit verschwindet nach einem solchen Kauf nicht mehr, auch auf deinem eigenen Server. Das Limit hat sie immer mitgezählt. [Ausgaben](docs/public/de/spending.md).
- Das erste Tageslimit zählt alles mit, was die Organisation an diesem Tag schon gekauft hat. Keyword-Recherche, lokale Rankings, KI-Sichtbarkeit, Agenten, Domainprüfungen und Texte über die Firma fehlten bisher. An diesem ersten Tag ließ sich deshalb mehr kaufen, als das Limit erlaubt. Schon gesetzte Limits bleiben, wie sie sind. [Limits und Kundenabrechnung](docs/public/de/billing-report.md).
- Aufträge warten bei einem Ausfall oder Neustart und laufen danach weiter.
- Beim Neustart wartet der Server zuerst auf Keyword-, Domain- und Backlinkdaten, die er beim Anbieter schon bestellt hat, und speichert sie.

### Organisationen und Konten

- Leg ein Konto mit E-Mail-Adresse, Passwort und einem Code aus einer E-Mail an. Gib deine erste Website ein, ihre Prüfung startet auf derselben Seite. Ein vergessenes Passwort setzt du selbst neu.
- Schütze dein Konto mit einem Code aus einer Authenticator-App und acht Ersatzcodes. [Zweite Anmeldung](docs/public/de/account.md#zweite-anmeldung).
- Betreiber entscheiden, ob sich jeder registrieren darf. Ohne Mailserver geben sie jedes Konto frei. [Registrierung erlauben](docs/public/de/installation.md#registrierung-erlauben).
- Verwalte mehrere Kunden und ihre Websites in einer Organisation. Gib Personen Zugriff auf einzelne Websites und [übergib eine Website](docs/public/de/site-transfer.md) an eine andere Organisation.
- Archiviere eine Website, einen Kunden oder eine ganze Organisation, dann bleibt alles lesbar und kostet nichts mehr. Gelöschtes kommt in den Papierkorb und lässt sich zurückholen. Endgültig gelöscht wird vorerst nichts. Dein eigenes Konto löschst du im Profil. [Archivieren und löschen](docs/public/de/closing.md).
- Lege fest, wie viel jedes Mitglied im Monat ausgeben darf, dazu Limits je Kunde und Website. [Ausgaben je Mitglied](docs/public/de/spending.md).
- Lade Personen mit oder ohne Konto ein und bestimme, was sie auf welchen Websites dürfen. Über Admins entscheidet nur der Inhaber, deshalb können Admins sich nicht gegenseitig entfernen. Alles andere dürfen sie, auch Websites anlegen und Module schalten. Wer bearbeiten darf, kauft Daten im eigenen Ausgabelimit. Berichte versenden und endgültig löschen darf nur, wer verwalten darf. [Personen einladen](docs/public/de/account.md#personen-einladen).
- Sieh deine Sitzungen einzeln, beende sie und ändere deine E-Mail-Adresse selbst. [Dein Konto](docs/public/de/account.md).
- Betreiber sehen alle Konten der Installation, laden Personen ein, sperren sie und verschicken Links für ein neues Passwort. [Nutzer verwalten](docs/public/de/users.md).

### API und MCP

- Lies Ergebnisse über REST und MCP, mit OAuth oder einem Schlüssel für eine Website. Dieser Zugang liest nur und kann nichts kaufen. [Programme verbinden](docs/public/de/mcp.md).
- Abgelehnte Anfragen antworten mit Problem Details nach RFC 9457, einem festen Code und einer Referenz. [Fehler](docs/public/de/errors.md).

### Eigenbetrieb

- Installiere mit einem Docker-Befehl. PostgreSQL ist die einzige Datenbank. [Installieren und betreiben](docs/public/de/installation.md).
- Verbinde eigene Konten für SEO-Daten und KI-Modelle im Admin-Bereich, mit Tages- und Monatslimits. [Datenanbieter](docs/public/de/providers.md).
- Die Keyword-Recherche läuft im Dienst für den Datenkauf. Kostenlose Google-Vorschläge starten ohne Datenkonto, gekaufte Daten folgen, sobald dein Konto gespeichert ist.
- Verbinde eine selbst gehostete Installation einmal und kaufe SEO-Daten und KI-Antworten aus deinem Guthaben bei Crawl Foundry, ohne Konto bei einem Datenanbieter. Setze Limits je Installation und Organisation, sieh jeden Kauf und wechsle jederzeit zurück zu deinem eigenen Schlüssel. Ein Kauf, den Crawl Foundry nicht annehmen kann, endet ohne Berechnung und nennt den Grund. [Connect](docs/public/de/connect.md).
- Veröffentlichte Versionen sind signiert. Ein Update legt zuerst eine Sicherung an und testet sie. [Signierte Updates](docs/public/de/update-policy.md) und [Sicherung wiederherstellen](docs/public/de/recovery.md).
- Oberfläche und Anleitungen gibt es auf Deutsch und Englisch.
