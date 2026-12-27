# Two suppliers of SEO data · Zwei Anbieter für SEO-Daten

Status · Accepted · Angenommen

## English

### Decision

**A second supplier stands beside DataForSEO.** SE Ranking delivers the kinds listed in `secondSupplies`. Installations with one supplier look and behave as before. Since December 2026 the hint of a value names its supplier and date there too.

**One purchase has one supplier.** For each kind of data one supplier leads, chosen for the installation in `app.data_source` and, if wanted, for one website. The first one connected leads until somebody chooses. The other one may be asked once for what the leading one has no value for. Person and server see one price with one binding maximum, but each supplier has its own order and its own receipt. If the first supplier fails as a whole, there is no gap to fill and nothing is asked.

**Values keep their supplier and their date.** Figures of the second supplier live in `data.supplier_metric`, one row per keyword and measurement, at most 24. They never overwrite or change a value of the first one and are never averaged. A reading names its supplier only when it is not the first one. Scores such as difficulty follow the scale of their supplier and are not compared across suppliers.

**Related keywords belong to a research.** Whoever leads `keywordDiscovery` delivers them. The plan of a `supplier_ideas` task names the research, and SQL checks its website and organization at admission, before each request and before storing. Figures live in `data.supplier_idea`, one row per term, market and supplier. A term both suppliers know is one candidate and shows the figures of one of them.

**One volume everywhere.** The keyword table, the research and the rankings follow the same rule: the second supplier counts where it leads `keywordMetrics` or where no other source knows a volume. A stored ranking keeps the volume it was measured with. Because that volume does not name its supplier, programs get no figures derived from it while values without an agreement are stored.

**Purchases are tasks of the research engine.** Every purchase from the second supplier is a row in `data.discovery_task` with the meter `seranking` and a kind `supplier_…`. Preview, consent, limits, queue, lease, settlement and cancellation are the ones that exist. `packages/core/src/supplier-jobs.ts` adds what a kind of data needs, `supplier-runner.ts` runs all of them.

**The balance is the receipt.** The supplier names no order and no cost. Its free balance is read before and after each request, and one request at a time leaves for the account. The balance before it is stored together with the intent to send.

- Answered: the difference is charged, at most the confirmed maximum. If no difference is readable, the maximum is charged.
- Refused with a 4xx: free.
- No answer: the request is never sent again. An unchanged balance means nothing was carried out and nothing is charged. A lower one is charged up to the maximum. An unreadable one keeps the maximum reserved for a day.

Other work with the same account lowers the balance too. That can raise a charge up to the confirmed maximum and never above it. A separate key does not help, because the balance belongs to the account.

**The price is a setting.** The supplier bills credits at a price that depends on the contract. The operator enters euros per 1,000 credits. The price version is part of the preview, and a change of price or account ends open previews and purchases that have not left yet.

**Only keyword metrics are sold through Cloud and Connect.** The key is sealed like the others and never leaves the server of the operator. A sale needs an account of the operator, a recorded agreement, a paid probe with the same key, account and price, and an opened channel. The price for 1,000 credits comes from the operator and stays the same from the offer to the receipt. Only credits proven by an answer are charged. Through Connect an answer counts once the installation has collected it. The other kinds need an own account in a self-hosted installation. Programs neither read nor buy these values until an agreement for the account names their channel.

**One consent per supplier for programs.** The operator confirms for each account on its own that its contract allows programs (`supplier_consent.sql`). The consent for one supplier never opens the other. An account of the second supplier has no login, so another key counts as another account and ends its consent. A value that a program may not have is `null` with `not_shared`. Where the second supplier leads, the first one never stands in for it. Answers name the supplier once and again at a value only if it differs.

### Not chosen

- A plug-in system for suppliers. Two suppliers need one interface per kind of data, not a registry.
- Sending both requests at once and keeping the better value. That buys twice.
- Repeating a lost request when the balance is unchanged. The balance may lag, so the person decides.

## Deutsch

### Entscheidung

**Neben DataForSEO steht ein zweiter Anbieter.** SE Ranking liefert die Datenarten aus `secondSupplies`. Installationen mit einem Anbieter sehen aus und verhalten sich wie bisher. Seit Dezember 2026 nennt der Hinweis am Wert auch dort Anbieter und Datum.

**Ein Kauf hat einen Anbieter.** Je Datenart führt ein Anbieter, gewählt für die Installation in `app.data_source` und auf Wunsch für eine einzelne Website. Der zuerst verbundene führt, bis jemand wählt. Der andere darf einmal nach dem gefragt werden, wozu der führende keinen Wert hat. Person und Server sehen einen Preis mit einem verbindlichen Höchstbetrag, jeder Anbieter hat aber eine eigene Bestellung und einen eigenen Beleg. Scheitert der erste Anbieter ganz, gibt es keine Lücke zu füllen und nichts wird abgefragt.

**Werte behalten Anbieter und Datum.** Kennzahlen des zweiten Anbieters stehen in `data.supplier_metric`, eine Zeile je Keyword und Messung, höchstens 24. Sie überschreiben und verändern nie einen Wert des ersten und werden nie gemittelt. Eine Messung nennt ihren Anbieter nur, wenn es nicht der erste ist. Bewertungen wie die Schwierigkeit folgen der Skala ihres Anbieters und werden nicht über Anbieter hinweg verglichen.

**Ähnliche Keywords gehören zu einer Recherche.** Es liefert, wer `keywordDiscovery` führt. Der Plan einer Aufgabe `supplier_ideas` nennt die Recherche, und SQL prüft deren Website und Organisation bei der Zulassung, vor jeder Anfrage und vor dem Speichern. Kennzahlen stehen in `data.supplier_idea`, eine Zeile je Begriff, Markt und Anbieter. Ein Begriff, den beide Anbieter kennen, ist ein Kandidat und zeigt die Werte von einem der beiden.

**Überall dasselbe Suchvolumen.** Keyword-Tabelle, Recherche und Rankings folgen derselben Regel: Der zweite Anbieter zählt, wo er `keywordMetrics` führt oder wo keine andere Quelle ein Volumen kennt. Ein gespeichertes Ranking behält das Volumen seiner Messung. Weil dieses Volumen seinen Anbieter nicht nennt, erhalten Programme keine daraus berechneten Werte, solange Werte ohne Vereinbarung gespeichert sind.

**Käufe sind Aufgaben der Recherche.** Jeder Kauf beim zweiten Anbieter ist eine Zeile in `data.discovery_task` mit dem Zähler `seranking` und einer Art `supplier_…`. Vorschau, Einwilligung, Grenzen, Warteschlange, Sperre, Abrechnung und Abbruch sind die vorhandenen. `packages/core/src/supplier-jobs.ts` ergänzt, was eine Datenart braucht, `supplier-runner.ts` führt alle aus.

**Das Restguthaben ist der Beleg.** Der Anbieter nennt weder Bestellung noch Kosten. Sein kostenlos abrufbares Restguthaben wird vor und nach jeder Anfrage gelesen, und je Konto geht nur eine Anfrage zugleich hinaus. Der Stand davor wird zusammen mit der Absicht zu senden gespeichert.

- Beantwortet: Berechnet wird die Differenz, höchstens der bestätigte Betrag. Ist keine Differenz lesbar, wird der Höchstbetrag berechnet.
- Mit 4xx abgelehnt: kostenlos.
- Keine Antwort: Die Anfrage geht nie ein zweites Mal hinaus. Ein unverändertes Guthaben heißt, dass nichts ausgeführt und nichts berechnet wird. Ein niedrigeres wird bis zum Höchstbetrag berechnet. Ist es nicht lesbar, bleibt der Höchstbetrag einen Tag reserviert.

Auch andere Arbeit mit demselben Konto senkt das Guthaben. Das kann den Betrag bis zum bestätigten Höchstbetrag erhöhen, nie darüber. Ein eigener Schlüssel hilft nicht, weil das Guthaben zum Konto gehört.

**Der Preis ist eine Einstellung.** Der Anbieter rechnet Punkte ab, deren Preis vom Vertrag abhängt. Der Betreiber trägt Euro je 1.000 Punkte ein. Die Preisversion ist Teil der Vorschau, und ein neuer Preis oder ein neues Konto beendet offene Vorschauen und Käufe, die noch nicht unterwegs sind.

**Über Cloud und Connect werden nur Keyword-Kennzahlen verkauft.** Der Schlüssel wird wie die anderen verschlüsselt und verlässt den Server des Betreibers nie. Ein Verkauf braucht ein Konto des Betreibers, eine erfasste Vereinbarung, einen bezahlten Probeabruf mit demselben Schlüssel, Konto und Preis und einen geöffneten Kanal. Den Preis für 1.000 Punkte legt der Betreiber fest, er gilt unverändert vom Angebot bis zum Beleg. Berechnet werden nur Punkte, die eine Antwort belegt. Über Connect zählt eine Antwort, sobald die Installation sie abgeholt hat. Die anderen Arten brauchen ein eigenes Konto in einer selbst gehosteten Installation. Programme lesen und kaufen diese Werte erst, wenn eine Vereinbarung für das Konto ihren Kanal nennt.

**Je Anbieter eine Zusage für Programme.** Der Betreiber bestätigt für jedes Konto einzeln, dass dessen Vertrag Programme erlaubt (`supplier_consent.sql`). Die Zusage für den einen Anbieter öffnet nie den anderen. Ein Konto des zweiten Anbieters hat keinen Login, deshalb zählt ein anderer Schlüssel als anderes Konto und beendet dessen Zusage. Ein Wert, den ein Programm nicht bekommen darf, ist `null` mit `not_shared`. Führt der zweite Anbieter, springt der erste nie für ihn ein. Antworten nennen den Anbieter einmal und am Wert nur, wenn er abweicht.

### Nicht gewählt

- Ein Erweiterungssystem für Anbieter. Zwei Anbieter brauchen eine Schnittstelle je Datenart, kein Verzeichnis.
- Beide Anfragen zugleich senden und den besseren Wert behalten. Das kauft doppelt.
- Eine verlorene Anfrage bei unverändertem Guthaben wiederholen. Das Guthaben kann nachlaufen, deshalb entscheidet die Person.
