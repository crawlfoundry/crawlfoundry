# Lasting Connect links · Dauerhafte Verbindung mit Connect

Status · Accepted for local verification · Zur lokalen Prüfung angenommen

## English

### Decision

A self-hosted installation connects once and then buys SEO data and AI answers from the balance of an organization in the Cloud. The connection has no expiry date and belongs to the paying organization. Either side can end it at any time.

Connect is a **source of the installation account**. It takes the place of the supplier account stored in the operator settings. Quotes, approvals, limits, schedules, workers and receipts stay the same, so there is one way to buy. The installation applies its own limits first, the Cloud then reserves the confirmed maximum in the [EUR ledger](0004-eur-ledger.md) and settles the actual cost.

A separate process, the relay, answers installations. It holds the supplier account for Connect, has no session and no website. Installations always start the connection, so they need no public address. Both sides sign with Ed25519. The product pins the relay key.

An order is stored before it is sent and is never sent twice. A lost reply is read again. Purchased data may outlive the connection only if the supplier agreement allows it, and the relay signs that right for every product.

Whether programs, reports, exports and other websites may use purchased data depends on the same agreement. Only the operator of the relay knows it. The relay therefore states these ways for each product in a call of its own, signed for the link, and the installation keeps every change. The newest statement decides. We rejected a new field in the status, because either side refuses fields it does not know, and a permission at each purchase, because it would not reach earlier purchases or an ended agreement.

### Consequences

- An installation without an address reachable from outside can connect. The former profile required one on both sides.
- The Cloud pays the supplier for answers that an installation never collects. They are deleted after seven days and settled.
- A supplier agreement counts for as long as the contract lasts. The operator opens and closes the sale separately and sets a monthly purchase limit.
- AI answers have their own source, separate from SEO data. Answers of Google follow the source of SEO data, answers of GPT, Claude and Perplexity the source of AI answers. A run is one order for each supplier and every question one part of it. Each order is rounded up to a cent once. Own keys for OpenAI and Gemini and agents stay as they are.
- A former `connect-local` installation [returns to a normal self-host](../connect.md#leave-the-former-profile) and connects again. The step is one way. `connect-cloud` can already sell over links. Both modes remain until their installations have moved, and [ADR 0015](0015-connect-recovery.md) still applies to their books.

[Protocol](../connect.md) · [Installation](../../tests/db/connect-installation.test.ts) · [Relay](../../tests/db/connect-relay.test.ts)

## Deutsch

### Entscheidung

Eine selbst gehostete Installation verbindet sich einmal und kauft danach SEO-Daten und KI-Antworten aus dem Guthaben einer Organisation in der Cloud. Die Verbindung hat kein Ablaufdatum und gehört der zahlenden Organisation. Beide Seiten können sie jederzeit beenden.

Connect ist eine **Quelle des Installationskontos**. Es tritt an die Stelle des Lieferantenkontos aus den Betreiber-Einstellungen. Angebote, Freigaben, Limits, Zeitpläne, Worker und Belege bleiben dieselben, es gibt also nur einen Kaufweg. Zuerst gelten die Limits der Installation. Danach reserviert die Cloud den bestätigten Höchstbetrag im [EUR-Buch](0004-eur-ledger.md) und rechnet die tatsächlichen Kosten ab.

Ein eigener Prozess, das Relay, beantwortet die Installationen. Er hält das Lieferantenkonto für Connect und kennt weder Sitzungen noch Websites. Die Verbindung geht immer von der Installation aus, sie braucht deshalb keine öffentliche Adresse. Beide Seiten signieren mit Ed25519. Der Schlüssel des Relays steht fest im Produkt.

Ein Auftrag wird vor dem Senden gespeichert und nie zweimal gesendet. Eine verlorene Antwort wird erneut gelesen. Gekaufte Daten überdauern die Verbindung nur, wenn die Zusage des Lieferanten es erlaubt. Dieses Recht signiert das Relay je Produkt.

Ob Programme, Berichte, Exporte und andere Websites gekaufte Daten nutzen dürfen, hängt an derselben Zusage. Nur der Betreiber des Relays kennt sie. Das Relay nennt diese Wege deshalb je Produkt in einem eigenen Aufruf, für die Verbindung signiert, und die Installation bewahrt jede Änderung auf. Die neueste Auskunft entscheidet. Verworfen haben wir ein neues Feld im Status, weil beide Seiten unbekannte Felder ablehnen, und eine Erlaubnis je Kauf, weil sie weder frühere Käufe noch ein Vertragsende erreicht.

### Folgen

- Auch eine Installation ohne von außen erreichbare Adresse kann sich verbinden. Das frühere Profil verlangte auf beiden Seiten eine.
- Holt eine Installation eine Antwort nie ab, bezahlt die Cloud den Lieferanten trotzdem. Die Antwort wird nach sieben Tagen gelöscht und der Auftrag abgerechnet.
- Die Zusage eines Lieferanten gilt so lange wie der Vertrag. Der Betreiber öffnet und schließt den Verkauf getrennt davon und setzt eine monatliche Einkaufsgrenze.
- KI-Antworten haben eine eigene Quelle, getrennt von den SEO-Daten. Antworten von Google folgen der Quelle für SEO-Daten, Antworten von GPT, Claude und Perplexity der Quelle für KI-Antworten. Ein Messlauf ist je Lieferant ein Auftrag und jede Frage ein Teil davon. Je Auftrag wird einmal auf einen Cent aufgerundet. Eigene Schlüssel für OpenAI und Gemini sowie Agenten bleiben, wie sie sind.
- Eine frühere Installation mit `connect-local` [wird wieder ein normaler Eigenbetrieb](../connect.md#leave-the-former-profile) und verbindet sich neu. Der Schritt geht nur in diese Richtung. `connect-cloud` kann bereits über Verbindungen verkaufen. Beide Betriebsarten bleiben, bis ihre Installationen umgezogen sind, und für deren Bücher gilt weiterhin [ADR 0015](0015-connect-recovery.md).

[Protokoll](../connect.md) · [Installation](../../tests/db/connect-installation.test.ts) · [Relay](../../tests/db/connect-relay.test.ts)
