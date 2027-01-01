# Access and spending of agents · Zugang und Ausgaben von Agenten

Status · Accepted · Angenommen

## English

### Decision

**A connection acts for one person in one organization.** A key or OAuth sign-in at `/mcp` may cover selected websites across clients, all current websites as a snapshot, or all current and future websites. Only the explicit last choice includes new clients and websites with the same rights, also a website that another organization hands over. Existing connections and `/mcp/<client>` stay restricted to one client. An external program can combine separate replies, so keep separate connections when clients require isolation. Only an owner creates, changes or ends one, and only with a session in the browser. No program can grant, widen or renew rights.

**SQL selects the client for each call.** One credential authenticates the parent. Each child grant belongs to the same organization and creator and names one client. Only `sites_list` spans clients. Every other call on a new connection selects a website, implicitly only when exactly one is available. SQL resolves its current child grant and rechecks access in every transaction. A client move preserves membership in both “all” modes. Selected websites drop out on a move. A domain change or transfer out removes the website in every mode. Removing a client also excludes its future websites. Ending the parent or losing ownership ends all grants.

**Report templates are the one thing of the whole organization.** Every connection with the area reads them, because a template holds a structure and no data of a client. A connection changes, deletes and brings back only what it created itself, and the template remembers which one that was. As soon as a person changes it, it belongs to the people. Otherwise a program for one client could rewrite what reaches all others.

**Rights are area × `read`, `write`, `delete`, `run`, `buy`.** They live in `app.grant_right`, the websites in `app.grant_site`. SQL checks both in every transaction, together with revocation, expiry, the client the website belongs to now and the current role of the person behind it. If the person loses the right, the program loses it at the same moment. Keys from [ADR 0007](0007-durable-reader-keys.md) and [ADR 0009](0009-mcp-oauth.md) keep exactly the rights they had. They have no rows in these tables and never pass the new checks.

**Nothing opens as a whole.** `app.grant_opening` lists the allowed pairs of area and right with their module. Without a row a pair stays closed, even when the owner granted it. A migration opens a pair only after its services were checked. Checks that needed a session in the browser use `app.person_or_grant` or `app.grant_opens_team` instead, which follow this list.

**The channel comes from the sign-in.** `app.channel()` answers `app`, `api`, `mcp` or `agent`. No input can set it. Without a valid sign-in it answers `none`, which opens nothing. Conditions about rights are written so that an unknown answer refuses, `IS NOT TRUE` instead of `NOT`. The timers of the server have no sign-in. They continue only what a person or a confirmed preview already ordered. Bought data leaves the app only when the stored supplier agreement names the channel. Otherwise the value is `null` with the reason `not_shared`, or the call fails with `not_shared` when nothing else is left. An empty list would look like a measured result. **Own runs read only their website.** `app.catalog_reader` checks the live run and its read matrix. `app.person_or_grant` stays closed. Purchased data requires the same releases as MCP. Each statement sees committed revocations. See `tests/db/own-agent-access.test.ts` and `tests/db/own-agent-attack.test.ts`.

**One description per capability.** `packages/core/src/capabilities` describes each capability once: area, right, input, output, REST path, texts and an example. The REST endpoint, the OpenAPI document, the MCP tool, the check of the right and the record of the call follow from it. The server does not start when a right or a valid example is missing. `tests/db/capabilities.test.ts` calls every capability through both ways and checks a missing right, a foreign client, a foreign website, an ended connection and invalid input. New capabilities are covered without a new test.

**Every answer has the same frame.** It names website, period, age, source, coverage, cost, next page and a link into the app. Unknown values are `null` with a reason, never 0. Fields with text from websites, searches or saved knowledge are listed under `untrusted`. Both lists name only fields of this answer. Invalid input names the fields, for a choice also the allowed values, and never repeats what was sent. A period that is only named ends on the last day with data, so days nobody measured yet never look like a loss.

**Words of another program are no order.** Goals and instructions of a task name who wrote them. SQL hands the words of a connection or an agent to another connection as `proposed` until a person confirms, assigns or starts the task in the app. The confirmation counts for the version the person read, later words of programs wait again. Constraints stay proposed, because the app does not show them. Agents start by themselves only on confirmed words. When a program rewords an agent itself, the schedule waits until a person confirms it again.

**Tools stay few and honest.** A tool bundles capabilities with the same right through `view` or `action`. Reading and changing never share a tool, because programs let people allow a tool for good. `destructiveHint` is true for everything that may replace or remove something. The core tools ask clients to load them at once, the others are found through the tool search of the client. Clients without one use `/mcp?tools=compact`. It offers the core tools, a search and one calling tool each for reading, changing, deleting and buying, so the client still asks at the right moment.

**The record holds no content.** `app.grant_call` stores website, area, right, capability, outcome and duration for 90 days. It never stores input, search terms or answers.

**Signing in.** The scope `mcp` creates a connection. A token is bound to the exact address, `/mcp` or `/mcp/<client>`. A connection made this way ends after 90 days without use. `X-Crawl-Client` is only needed by the old keys of one website.

**Doors without a sign-in have a limit.** Registering a program and opening the consent page count per sender and together, and what nobody uses goes away. One sender cannot lock out the others. A connection keeps at most 100 open previews, the oldest make room.

### Reads by our own agents

The server runs catalog reads with its existing app connection. Local development calls the same handler in process. Isolated deployments reuse the repository socket protocol on a separate private volume, mounted read-only by the agent. This works without GitHub and keeps the app login on the server.

The worker sends a generation proof, call ID, capability and input. Only the digest reaches SQL. The read catalog adds two tools. `query_data` runs one query by its ID and lists the queries open to the agent type and enabled modules, each with a few words and its required fields. `describe_query` returns the fields of up to three queries. A wrong input is answered with the fields to correct and the valid input. One tool per area would repeat all fields in every round, up to 37,000 characters. The two tools stay below 8,000, and a test keeps that limit. The loop counts their schemas in the price estimate and marks all returned data as untrusted. The general read catalog stays closed to Connect, own computers and single cloud instructions.

**File proposals.** The same channel carries a separate request for an assigned maker. The worker supplies the organization, website and task outside model input. SQL binds the project to the generation proof and checks the live assignment, payer and access on every call. Only the app reads GitHub. It saves the proposal and files together for human review, without running them. Eligible Connect runs request the same two file tools through an optional profile field. Older profiles keep their original tools.

The server checks the resolved capability before filling defaults and rechecks the run in a fresh read-only transaction before returning. A module revoked during a call discards the whole answer, including any secondary data. Each server allows discovery and 240 calls per run in ten minutes and 300 requests per agent per minute. Events record the capability, generation, call ID, duration and outcome. They omit the proof, input and answer. If the channel fails, the model gets `unavailable` and keeps its original tools. At most four calls work at once, so a busy or taken over agent service cannot use up the database connections of the app. The app also starts when the socket cannot open and logs `agent_catalog.unavailable`.

### Spending

**An owner agrees once, within limits.** The spending mandate in `app.grant_mandate` names the connection, its websites, product groups, payer, the maximum per purchase, per 30 days and overall, and its end, usually after 90 days. The sentence the owner confirmed is stored with it. Within the mandate this counts as the explicit consent to a purchase. Only an owner with a session in the browser can set, raise or renew one. A raise ends the old mandate and starts a new one. Lowering, pausing and ending apply at once. No program can do any of it.

**A program confirms a preview, never a price.** Every purchase starts with a stored preview in `jobs.agent_offer`. It holds items, unit prices, free reuse, payer and the binding maximum, and belongs to one connection, one website and one version of the prices for five minutes. `purchases_confirm` takes only its ID. Confirming twice orders once.

**One budget covers every child grant.** Each preview, purchase and call stays with its client. Open previews and questions count per connection. What the budget has left is shown to owners only, because it says something about the other clients. Admission and dispatch lock the parent mandate and use the same purchase, 30-day and lifetime limits across clients. Both check the website IDs stored at confirmation. That list only shrinks: a website that leaves the organization or changes its domain drops out for good. A new website or different payer requires approval. The owner sends the websites and the payer they saw. If either changed meanwhile, SQL refuses the mandate with `conflict`, so it never covers a website nobody looked at.

**Scope can change without replacing credentials.** The parent records whole clients and individual exclusions. The child records whether its client is off and remembers the former subset for a fixed selection. Future access follows the current client after moves and restores. Admins may move websites, but only owners widen a connection. A website leaving a client that is off therefore becomes an individual exclusion. A website handed over to another organization becomes one too. Its archived copy stays off for every connection until an owner switches it on, even after a restore. Exceptions for something in the trash stay hidden and survive a replacement of the rules. An owner replaces the rules in one transaction. Other readers see only connections reaching their visible websites.

**There is no second ledger.** The mandate is one more limit in `billing.applies`, next to those of organization, client, website and person. Reservation, settlement and release stay where they were. A purchase by a program holds the same rows as one by a person and leaves the same receipt.

**Periods last 30 days from the consent.** With calendar months, 90 days could touch four of them.

**Outside the mandate a person decides.** The question is open for 24 hours. Anyone with the right to buy on this website can approve this one purchase at the price shown then. The connection cannot, not even in the name of its owner. Approved purchases do not use up the mandate. Fresh data although current data is there always needs a person, so does a schedule that could cost more than the mandate has left.

**The rules hold twice.** SQL checks connection, person, mandate, approval and supplier agreement when an order is accepted and again right before it is sent. An ended connection also stops approved orders that have not gone out. A paused mandate stops only what was bought within it. What went out is collected and settled once. A lost answer is looked up by its order ID and never bought again.

**The same data is not bought twice.** A preview counts what is stored and names what is already on its way, also from people and other connections of the website. `project_context` shows the same before a program asks for a preview: what was bought, how old it is and until when it stays current. It uses the periods of the previews, so both always agree. It is no second store. A preview knows only what was there when it was made. If the same thing was bought or partly started since then, through this or another connection, confirming it answers `conflict`, and a new preview shows what is left. This also holds for an approval and for a price a person has open in the app.

**A schedule sets its whole amount aside.** One confirmed preview pays for every run until the end. Each run counts against the limits of the schedule and of the mandate. Without a new preview a program may only make a schedule smaller, pause it or end it. It never moves a paid run forward, adds one, or widens what a run covers, even when today's price stays the same. This includes the questions and keywords a schedule asks about. A free schedule needs the right to do the same by hand, `run` for a crawl or an index check, `write` for a report. A new mandate takes over the running schedules of the old one. When the connection or its mandate ends, its schedules pause with a reason. A person who resumes one takes it over.

**Watching a keyword can spend.** It steers what a running schedule for rankings pays for. A program therefore needs `buy` for it as soon as such a schedule exists.

**Mail reaches only addresses a person allowed.** A program proposes recipients, a person allows them. The same holds for the address that receives the answers. A refusal by a person stays until a person changes it. A mail planned by a program leaves only while its connection still stands with its right.

**A crawl that costs money is a purchase.** Where our own computing has a price, a crawl of a program needs a preview, `buy` for the site audit and a budget or an approval. A trigger on the operation refuses every other way, whatever its size. The free first audit of a provider stays a choice of a person in the app.

**The payer belongs to the consent.** It is the balance, the connected organization or the own supplier account. On an installation that only has example data the balance pays. If another one pays later, the mandate rests until an owner confirms it again.

### Website knowledge

Confirmed statements use the current profile fields and notes. Proposals hold their own words only until acceptance. Each group has a lease and a durable send marker under one reserved order. The fetch worker and model adapter exchange page text through authenticated encrypted notifications. Losing a notification before dispatch can require another page read. Losing a receipt after dispatch blocks a repeat charge. The prompt describes the format of the reply, because the model catalog only guarantees tools. Every statement is checked on its own, so one bad item or a cut reply loses nothing else that was paid for. Programs can propose and order through the existing mandate, while confirmation requires a human session.

### Consequences

- An area package adds a contract, a file of capabilities, rows in `app.grant_opening` and prepared rows for its examples. It does not touch the server, the protocol or the rights.
- An area that sells adds one source with two functions, one that offers and one that orders (`packages/core/src/purchases`). A new kind of order needs the trigger `jobs.note_agent_order` and the check `jobs.agent_may_send`. Without them SQL refuses it for connections. It also adds its part to `packages/core/src/capabilities/purchased.ts`, so programs see what is already there.
- The root agent contract asks for explicit consent to every paid action. It has to name the mandate as this consent.
- A self-hosted installation needs a stored agreement for `api` and `mcp` too. For its own account the administrator confirms in the window of the provider that the contract allows it. This consent is a stored agreement like any other, with the confirmed wording, the person and the time, and it ends with a withdrawal or another account. Reports, links and exports by people do not depend on it. For data bought through Connect it is the agreement of Crawl Foundry, which [the relay states and signs](0017-connect-link.md). Without a statement the data stays in the app.
- Checks of a domain without a website name no client. Connections do not see them.

### Rejected

- **A single grant for the entire organization.** It would remove the client boundary from each query. The shared credential instead resolves to a client grant for each call.
- **Opening the existing access functions for all keys.** Every new area would be open by accident.
- **One tool per endpoint.** Hundreds of descriptions cost the program its attention.
- **One tool for everything.** The client could no longer ask before a change.
- **A budget kept apart from the ledger.** Two counts drift, and two orders at once could pass both.
- **A maximum price as input of the purchase.** A misled program would choose it. The preview fixes it.
- **Approvals that raise the mandate.** One exception would become a standing permission.

## Deutsch

### Entscheidung

**Eine Verbindung handelt für eine Person in einer Organisation.** Jeder fachliche Aufruf bleibt bei einem Kunden. Nur Inhaber legen eine Verbindung an, ändern oder beenden sie, und nur mit einer Sitzung im Browser. Kein Programm kann Rechte vergeben, erweitern oder verlängern.

**Die Reichweite kann sich bei gleicher Anmeldung ändern.** Die Verbindung merkt sich ganze Kunden und einzeln ausgeschlossene Websites. Der Kundenzugang speichert, ob er ausgeschaltet ist, und bei fester Auswahl die bisherige Teilmenge. Bei Freigaben für künftige Websites zählt nach einem Wechsel oder einer Wiederherstellung der aktuelle Kunde. Admins dürfen Websites verschieben, aber nur Inhaber weiten eine Verbindung aus. Verlässt eine Website einen ausgeschalteten Kunden, wird sie deshalb zur einzelnen Ausnahme. Das gilt auch für eine Website, die an eine andere Organisation übergeben wird. Ihre archivierte Fassung bleibt für jede Verbindung aus, bis ein Inhaber sie einschaltet, auch nach dem Wiederherstellen. Ausnahmen für etwas im Papierkorb bleiben verborgen und überstehen neue Regeln. Ein Inhaber ersetzt die Regeln in einer Transaktion. Andere Leser sehen nur Zugänge zu den für sie sichtbaren Websites.

**Berichtsvorlagen gehören als Einziges der ganzen Organisation.** Jede Verbindung mit dem Bereich liest sie, denn eine Vorlage enthält einen Aufbau und keine Daten eines Kunden. Ändern, löschen und zurückholen kann eine Verbindung nur, was sie selbst angelegt hat, und die Vorlage merkt sich, welche das war. Sobald ein Mensch sie ändert, gehört sie den Menschen. Sonst könnte ein Programm für einen Kunden umschreiben, was alle anderen erreicht.

**Rechte sind Bereich × `read`, `write`, `delete`, `run`, `buy`.** Sie stehen in `app.grant_right`, die Websites in `app.grant_site`. SQL prüft beides in jeder Transaktion, dazu Widerruf, Ablauf, den Kunden, zu dem die Website jetzt gehört, und die aktuelle Rolle der Person dahinter. Verliert die Person das Recht, verliert es das Programm im selben Moment. Schlüssel aus [ADR 0007](0007-durable-reader-keys.md) und [ADR 0009](0009-mcp-oauth.md) behalten genau ihre bisherigen Rechte. Sie haben keine Zeilen in diesen Tabellen und kommen durch keine der neuen Prüfungen.

**Nichts öffnet sich pauschal.** `app.grant_opening` nennt die erlaubten Paare aus Bereich und Recht mit ihrem Modul. Ohne Zeile bleibt ein Paar zu, auch wenn der Inhaber es vergeben hat. Eine Migration öffnet ein Paar erst, wenn seine Dienste geprüft sind. Prüfungen, die eine Sitzung im Browser verlangten, nutzen stattdessen `app.person_or_grant` oder `app.grant_opens_team`, die dieser Liste folgen.

**Der Kanal kommt aus der Anmeldung.** `app.channel()` antwortet `app`, `api`, `mcp` oder `agent`. Keine Eingabe kann ihn setzen. Ohne gültige Anmeldung antwortet er `none`, und das öffnet nichts. Bedingungen zu Rechten sind so geschrieben, dass eine unbekannte Antwort ablehnt, `IS NOT TRUE` statt `NOT`. Die Zeitgeber des Servers haben keine Anmeldung. Sie führen nur fort, was ein Mensch oder eine bestätigte Vorschau schon bestellt hat. Gekaufte Daten verlassen die App nur, wenn die gespeicherte Vereinbarung mit dem Lieferanten den Kanal nennt. Sonst ist der Wert `null` mit dem Grund `not_shared`, oder der Aufruf endet mit `not_shared`, wenn nichts anderes übrig bleibt. Eine leere Liste sähe wie ein gemessenes Ergebnis aus. **Eigene Läufe lesen nur ihre Website.** `app.catalog_reader` prüft den gültigen Lauf und seine Leserechte. `app.person_or_grant` bleibt geschlossen. Für gekaufte Daten gelten dieselben Freigaben wie für MCP. Jede Abfrage berücksichtigt einen inzwischen bestätigten Rechteentzug. Siehe `tests/db/own-agent-access.test.ts` und `tests/db/own-agent-attack.test.ts`.

**Eine Beschreibung je Fähigkeit.** `packages/core/src/capabilities` beschreibt jede Fähigkeit einmal: Bereich, Recht, Eingabe, Ausgabe, REST-Weg, Texte und ein Beispiel. Daraus entstehen der REST-Endpunkt, das OpenAPI-Dokument, das MCP-Werkzeug, die Prüfung des Rechts und der Protokolleintrag. Fehlt ein Recht oder ein gültiges Beispiel, startet der Server nicht. `tests/db/capabilities.test.ts` ruft jede Fähigkeit auf beiden Wegen auf und prüft fehlendes Recht, fremden Kunden, fremde Website, beendete Verbindung und ungültige Eingabe. Neue Fähigkeiten sind ohne neuen Test erfasst.

**Jede Antwort hat dieselbe Hülle.** Sie nennt Website, Zeitraum, Stand, Quelle, Abdeckung, Kosten, nächste Seite und einen Link in die App. Unbekannte Werte sind `null` mit Grund und nie 0. Felder mit Text von Websites, aus Suchen oder aus gespeichertem Wissen stehen unter `untrusted`. Beide Listen nennen nur Felder dieser Antwort. Eine ungültige Eingabe nennt die Felder, bei einer Auswahl auch die erlaubten Werte, und wiederholt nie, was gesendet wurde. Ein nur benannter Zeitraum endet am letzten Tag mit Daten, damit noch nicht gemessene Tage nie wie ein Verlust aussehen.

**Worte eines anderen Programms sind kein Auftrag.** Ziele und Anweisungen einer Aufgabe nennen, wer sie geschrieben hat. SQL gibt die Worte einer Verbindung oder eines Agenten an eine andere Verbindung als `proposed` weiter, bis ein Mensch die Aufgabe in der App bestätigt, zuweist oder startet. Die Bestätigung gilt für die Fassung, die der Mensch gelesen hat. Spätere Worte von Programmen warten wieder. Einschränkungen bleiben ein Vorschlag, weil die App sie nicht zeigt. Agenten starten von selbst nur auf bestätigten Worten.

**Wenige und ehrliche Werkzeuge.** Ein Werkzeug bündelt Fähigkeiten mit demselben Recht über `view` oder `action`. Lesen und Ändern teilen sich nie ein Werkzeug, weil Programme ein Werkzeug auf Dauer erlauben lassen. `destructiveHint` ist wahr für alles, was etwas ersetzen oder entfernen kann. Die Kernwerkzeuge bitten den Client, sie sofort zu laden, die übrigen findet er über seine Werkzeugsuche. Clients ohne Suche nutzen `/mcp?tools=compact`. Das bietet die Kernwerkzeuge, eine Suche und je ein Werkzeug zum Lesen, Ändern, Löschen und Kaufen, damit der Client weiter im richtigen Moment nachfragt.

**Das Protokoll enthält keine Inhalte.** `app.grant_call` speichert Website, Bereich, Recht, Fähigkeit, Ergebnis und Dauer für 90 Tage. Eingaben, Suchbegriffe und Antworten speichert es nie.

**Anmeldung.** Der Scope `mcp` erzeugt eine Verbindung. Ein Token ist an genau seine Adresse gebunden, `/mcp` oder `/mcp/<kunde>`. Eine so angelegte Verbindung endet nach 90 Tagen ohne Nutzung. `X-Crawl-Client` brauchen nur noch die alten Schlüssel einer Website.

**Türen ohne Anmeldung haben eine Grenze.** Das Anmelden eines Programms und das Öffnen der Zustimmungsseite zählen je Absender und insgesamt, und was niemand nutzt, verschwindet wieder. Ein Absender kann die anderen nicht aussperren. Eine Verbindung behält höchstens 100 offene Vorschauen, die ältesten machen Platz.

### Lesezugriff eigener Agenten

Der Server führt die Abfragen über seinen bestehenden App-Zugang aus. In der lokalen Entwicklung ruft der Agent dieselbe Funktion im gemeinsamen Prozess auf. Getrennte Dienste verwenden das Nachrichtenformat des Repository-Sockets in einem eigenen privaten Verzeichnis. Der Agent kann es nur lesen. Das funktioniert ohne GitHub und der App-Zugang bleibt beim Server.

Der Agentendienst sendet nur den Laufnachweis, die Aufruf-ID, die Fähigkeit und die Eingabe. SQL erhält nur den Prüfwert des Nachweises. Der Lesekatalog ergänzt zwei Werkzeuge. `query_data` führt eine Abfrage mit ihrer Kennung aus und nennt die für Agententyp und aktive Module erlaubten Abfragen mit wenigen Worten und ihren Pflichtfeldern. `describe_query` liefert die Felder von bis zu drei Abfragen. Eine falsche Eingabe wird mit den zu berichtigenden Feldern und der gültigen Eingabe beantwortet. Ein Werkzeug je Bereich würde alle Felder in jeder Runde wiederholen, bis zu 37.000 Zeichen. Die beiden Werkzeuge bleiben unter 8.000, und ein Test hält diese Grenze fest. Die Kostenschätzung zählt die Beschreibungen mit. Alle Antworten sind als fremde Inhalte markiert. Für Connect, eigene Computer und einzelne Cloud-Anweisungen bleibt der allgemeine Lesekatalog geschlossen.

**Dateivorschläge.** Über dieselbe Verbindung kann ein ausführender Agent Dateien für seine Aufgabe lesen und eine Änderung vorschlagen. Der Dienst gibt Organisation, Website und Aufgabe unabhängig von den Eingaben des Modells vor. SQL bindet das Projekt an die laufende Generation und prüft Zuweisung, Zahler und Rechte bei jedem Aufruf. Nur die App liest von GitHub. Sie speichert Vorschlag und Dateien gemeinsam zur Freigabe, ohne sie auszuführen. Bei zulässigen Connect-Läufen fordert ein zusätzliches Feld im Profil beide Werkzeuge an. Ältere Profile behalten ihre bisherigen Werkzeuge.

Der Server prüft die gewählte Abfrage vor dem Ergänzen von Vorgaben und den Lauf unmittelbar vor der Rückgabe in einer neuen Lesetransaktion. Wird währenddessen ein Modul entzogen, verwirft er die ganze Antwort samt ergänzenden Daten. Jeder Server erlaubt je Lauf die Abfrage des Angebots und 240 Aufrufe in zehn Minuten sowie 300 Anfragen je Agent und Minute. Das Laufereignis nennt Fähigkeit, Generation, Aufruf-ID, Dauer und Ergebnis. Nachweis, Eingabe und Antwort bleiben außen vor. Fällt der Kanal aus, erhält das Modell `unavailable` und behält die bisherigen Werkzeuge. Höchstens vier Aufrufe arbeiten gleichzeitig. So kann ein ausgelasteter oder übernommener Agentendienst die Datenbankverbindungen der App nicht aufbrauchen. Die App startet auch, wenn sich der Socket nicht öffnen lässt, und protokolliert `agent_catalog.unavailable`.

### Ausgaben

**Das Budget bleibt an die bestätigten Websites gebunden.** Alle Kundenzugänge teilen die Grenzen je Kauf, je 30 Tage und insgesamt. Nur Inhaber sehen das gemeinsame Restbudget. Annahme und Versand prüfen die bei der Bestätigung gespeicherten Websites. Diese Liste wird nur kürzer: Eine Website, die die Organisation verlässt oder ihre Domain ändert, fällt dauerhaft heraus. Weitere Websites brauchen eine Freigabe. Der Inhaber sendet die Websites und den Zahler mit, die er gesehen hat. Hat sich beides inzwischen geändert, lehnt SQL das Budget mit `conflict` ab. So gilt es nie für eine Website, die niemand angesehen hat.

**Ein Inhaber stimmt einmal zu, innerhalb von Grenzen.** Das Budget in `app.grant_mandate` nennt die Verbindung, ihre Websites, Warengruppen, Zahler, den Höchstbetrag je Kauf, je 30 Tage und insgesamt sowie das Ende, üblich nach 90 Tagen. Der bestätigte Satz ist mit gespeichert. Innerhalb des Budgets gilt das als ausdrückliche Zustimmung zu einem Kauf. Nur ein Inhaber mit einer Sitzung im Browser kann es setzen, erhöhen oder verlängern. Eine Erhöhung beendet das alte Budget und beginnt ein neues. Senken, Pausieren und Beenden gelten sofort. Kein Programm kann etwas davon.

**Ein Programm bestätigt eine Vorschau, nie einen Preis.** Jeder Kauf beginnt mit einer gespeicherten Vorschau in `jobs.agent_offer`. Sie enthält Posten, Einzelpreise, kostenlos Vorhandenes, Zahler und den verbindlichen Höchstbetrag und gehört fünf Minuten lang zu einer Verbindung, einer Website und einer Fassung der Preise. `purchases_confirm` nimmt nur ihre ID. Zweimal bestätigt ist einmal bestellt.

**Es gibt kein zweites Kassenbuch.** Das Budget ist eine weitere Grenze in `billing.applies`, neben denen von Organisation, Kunde, Website und Person. Reservierung, Abrechnung und Freigabe bleiben, wo sie waren. Der Kauf eines Programms belegt dieselben Zeilen wie der eines Menschen und hinterlässt denselben Beleg.

**Zeiträume dauern 30 Tage ab der Zustimmung.** Mit Kalendermonaten könnten 90 Tage vier davon berühren.

**Außerhalb des Budgets entscheidet ein Mensch.** Die Frage bleibt 24 Stunden offen. Wer auf dieser Website kaufen darf, kann diesen einen Kauf zum dann gezeigten Preis freigeben. Die Verbindung kann es nicht, auch nicht im Namen ihres Inhabers. Freigegebene Käufe verbrauchen das Budget nicht. Frische Daten trotz aktueller vorhandener brauchen immer einen Menschen, ebenso ein Zeitplan, der mehr kosten könnte, als vom Budget übrig ist.

**Die Regeln gelten zweimal.** SQL prüft Verbindung, Person, Budget, Freigabe und Vereinbarung mit dem Lieferanten, wenn eine Bestellung angenommen wird, und noch einmal unmittelbar vor dem Absenden. Eine beendete Verbindung hält auch freigegebene Bestellungen auf, die noch nicht hinausgegangen sind. Ein pausiertes Budget hält nur auf, was daraus gekauft wurde. Abgesendetes wird abgeholt und einmal abgerechnet. Eine verlorene Antwort wird über ihre Auftrags-ID gesucht und nie neu gekauft.

**Dieselben Daten werden nicht zweimal gekauft.** Eine Vorschau zählt, was gespeichert ist, und nennt, was schon unterwegs ist, auch von Menschen und anderen Verbindungen der Website. `project_context` zeigt dasselbe, bevor ein Programm nach einer Vorschau fragt: was gekauft wurde, wie alt es ist und bis wann es aktuell bleibt. Es nutzt die Fristen der Vorschauen, deshalb stimmen beide immer überein. Es ist kein zweiter Speicher. Eine Vorschau kennt nur, was bei ihrer Erstellung da war. Wurde dasselbe seitdem ganz oder teilweise bestellt, über diese oder eine andere Verbindung, antwortet die Bestätigung mit `conflict`, und eine neue Vorschau zeigt den Rest. Das gilt auch für eine Freigabe und für einen Preis, den ein Mensch in der App offen hat.

**Ein Zeitplan legt seinen ganzen Betrag zurück.** Eine bestätigte Vorschau bezahlt jeden Lauf bis zum Ende. Jeder Lauf zählt gegen die Grenzen des Plans und des Budgets. Ohne neue Vorschau darf ein Programm einen Plan nur verkleinern, pausieren oder beenden. Es zieht nie einen bezahlten Lauf vor, fügt keinen hinzu und erweitert nicht, was ein Lauf umfasst, auch wenn der Preis heute gleich bleibt. Das gilt auch für die Fragen und Keywords, nach denen ein Plan fragt. Ein kostenloser Plan braucht das Recht, dasselbe von Hand zu tun, `run` für einen Crawl oder eine Indexprüfung, `write` für einen Bericht. Ein neues Budget übernimmt die laufenden Pläne des alten. Endet die Verbindung oder ihr Budget, pausieren ihre Pläne mit einem Grund. Wer als Mensch einen davon fortsetzt, übernimmt ihn.

**Ein Keyword zu beobachten kann Geld kosten.** Es steuert, wofür ein laufender Zeitplan für Rankings bezahlt. Ein Programm braucht dafür `buy`, sobald es einen solchen Plan gibt.

**Post geht nur an Adressen, die ein Mensch erlaubt hat.** Ein Programm schlägt Empfänger vor, ein Mensch erlaubt sie. Dasselbe gilt für die Adresse, an die Antworten gehen. Lehnt ein Mensch eine Adresse ab, bleibt es dabei, bis ein Mensch es ändert. Eine von einem Programm geplante Mail geht nur hinaus, solange seine Verbindung mit ihrem Recht noch besteht.

**Ein Crawl, der Geld kostet, ist ein Kauf.** Wo unsere eigene Rechenzeit einen Preis hat, braucht der Crawl eines Programms eine Vorschau, `buy` für das Site Audit und ein Budget oder eine Freigabe. Ein Trigger am Vorgang lehnt jeden anderen Weg ab, egal wie klein. Das kostenlose erste Audit eines Anbieters bleibt die Entscheidung eines Menschen in der App.

**Der Zahler gehört zur Zustimmung.** Das ist das Guthaben, die verbundene Organisation oder das eigene Konto beim Lieferanten. Eine Installation, die nur Beispieldaten hat, zahlt vom Guthaben. Zahlt später jemand anderes, ruht das Budget, bis ein Inhaber es neu bestätigt.

### Wissen aus der Website

Bestätigte Aussagen verwenden die aktuellen Profilfelder und Notizen. Vorschläge speichern ihren eigenen Wortlaut nur bis zur Annahme. Der Auftrag reserviert den Gesamtbetrag und hält für jede Gruppe fest, wer sie gerade bearbeitet und ob die Anfrage gesendet wurde. Geschützte Seitenabrufe und Modellzugang tauschen den Text über verschlüsselte, authentifizierte Nachrichten aus. Geht eine Nachricht vor dem Versand verloren, kann ein weiterer Seitenabruf nötig sein. Fehlt danach der Kostenbeleg, bleibt ein zweiter Aufruf gesperrt. Das Format der Antwort steht in der Anweisung, weil der Modellkatalog nur Werkzeuge garantiert. Jede Aussage wird einzeln geprüft, damit ein Fehler oder eine abgeschnittene Antwort nichts anderes Bezahltes kostet. Programme dürfen vorschlagen und im Rahmen ihres Mandats bestellen. Bestätigen kann nur eine angemeldete Person.

### Folgen

- Ein Bereichspaket ergänzt einen Vertrag, eine Datei mit Fähigkeiten, Zeilen in `app.grant_opening` und vorbereitete Zeilen für seine Beispiele. Server, Protokoll und Rechte fasst es nicht an.
- Ein Bereich mit Käufen ergänzt eine Quelle mit zwei Funktionen, eine bietet an und eine bestellt (`packages/core/src/purchases`). Eine neue Art Bestellung braucht den Trigger `jobs.note_agent_order` und die Prüfung `jobs.agent_may_send`. Sonst lehnt SQL sie für Verbindungen ab. Dazu ergänzt er seinen Teil in `packages/core/src/capabilities/purchased.ts`, damit Programme sehen, was schon da ist.
- Die Regeln für Agenten im Hauptordner verlangen die ausdrückliche Zustimmung zu jeder bezahlten Aktion. Sie müssen das Budget als diese Zustimmung nennen.
- Auch eine selbst betriebene Installation braucht für `api` und `mcp` eine gespeicherte Vereinbarung. Bei Daten aus Connect ist es die Vereinbarung von Crawl Foundry, die [das Relay nennt und signiert](0017-connect-link.md). Ohne Auskunft bleiben die Daten in der App.
- Prüfungen einer Domain ohne Website nennen keinen Kunden. Verbindungen sehen sie nicht.

### Verworfen

- **Ein gemeinsamer Kundenzugang für die ganze Organisation.** Er würde die Trennung je Aufruf aufheben.
- **Die vorhandenen Zugangsfunktionen für alle Schlüssel öffnen.** Jeder neue Bereich stünde aus Versehen offen.
- **Ein Werkzeug je Endpunkt.** Hunderte Beschreibungen kosten das Programm seine Aufmerksamkeit.
- **Ein Werkzeug für alles.** Der Client könnte vor einer Änderung nicht mehr nachfragen.
- **Ein Budget neben dem Kassenbuch.** Zwei Zählungen laufen auseinander und zwei gleichzeitige Bestellungen kämen durch beide.
- **Ein Höchstpreis als Eingabe des Kaufs.** Ein fehlgeleitetes Programm würde ihn wählen. Die Vorschau legt ihn fest.
- **Freigaben, die das Budget erhöhen.** Aus einer Ausnahme würde eine dauerhafte Erlaubnis.
