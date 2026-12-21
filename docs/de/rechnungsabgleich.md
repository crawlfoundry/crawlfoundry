# Anbieterbelege mit den lokalen Kosten abgleichen

[English](../invoice-check.md)

Führe den Befehl auf dem Rechner der laufenden Installation aus. Der Betreiber muss aktiver Inhaber der Organisation sein und Zugriff auf alle Websites haben. Jeder Durchlauf prüft eine Website anhand eines konsistenten Datenbankstands. Die Prüfung ruft keinen Anbieter auf und verändert weder Buchungen noch Reservierungen.

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$INVOICE_FILE"
```

## Belegdatei vorbereiten

Prüfe Aussteller und Konto und bewahre die Originalbelege privat auf. Übertrage alle Anbieterpositionen der ausgewählten Aufträge in eine UTF-8-JSON-Datei, einschließlich berechneter Fehlversuche. Verwende die echte Aufgaben-, Antwort- oder Nachrichten-ID des Anbieters. Zeit, Betrag und lokale Anfrage-ID reichen zur Zuordnung nicht aus. Ein Sammelauftrag für mehrere Keywords gehört nur einmal in die Datei. Das Beispiel enthält erfundene Werte.

```json
{
  "organization": "df456675-e0bd-4af6-b91d-93dee9f06183",
  "workspace": "b846bca9-0ef6-439a-9818-c9e8e19d6450",
  "fromMs": 1796083200000,
  "untilMs": 1798761600000,
  "currency": "USD",
  "totalUsd": "0.01296",
  "items": [
    {
      "provider": "dataforseo",
      "externalId": "e3b457c0-9ba9-42e5-9d62-52cd6077cf5c",
      "amountUsd": "0.01296",
      "baseFeeUsd": "0.012"
    }
  ]
}
```

- Für Marktanalysen, Keywords, lokale Rankings und Google-KI-Antworten gilt `dataforseo`. Weitere Anbieter sind `openai`, `gemini`, `anthropic`, `perplexity` und `openrouter`.
- Der Zeitraum umfasst alle Freigaben ab `fromMs` bis ausschließlich `untilMs` in UTC-Unix-Millisekunden. Bei KI zählt der Start oder die Anlage des Laufs. Verspätete Belege gehören zum ursprünglichen Auftrag. Teile größere Zeiträume auf. Grenzen sind 31 Tage, 500 lokale Aufträge, 5.000 Positionen und 2 MiB.
- USD-Beträge sind nichtnegative Dezimalzahlen als Text mit bis zu 18 Nachkommastellen. Es gilt keine Toleranz. Eine Grundgebühr ist im Betrag enthalten. Gib `baseFeeUsd` nur an, wenn sie separat ausgewiesen ist. Der Abgleich prüft sie dann gegen den gespeicherten Tarif. Für den EUR-Betrag zählt der damalige Kurs, einmal auf volle Cent aufgerundet je Abrechnungseinheit oder Auftrag. Aufladungen und deren Gebühren bleiben getrennt.
- Halte Datei und Ausgabe vertraulich. Der Container erhält nur E-Mail, Organisation, Website und Zeitraum. Der Bericht enthält Beträge und SHA-256-Prüfsummen der Kennungen in UTF-8. Die Prüfsumme der Datei identifiziert die geprüfte Fassung. Sie beweist nicht deren Herkunft.

Verwende bei direkt abgerechneten Keyword-Rankings und Suchergebnissen im Eigenbetrieb den endgültigen USD-Betrag je Aufgabe. Liefert der Anbieter weniger Ergebnisse, kann der Endpreis niedriger ausfallen als im ursprünglichen Beleg. Bestätigt ein späterer Abruf für dieselbe Aufgabe einen niedrigeren Preis über null, speichert Crawl Foundry diesen Nachweis getrennt. Der Abgleich verwendet für alle übrigen Aufgaben den ursprünglichen Preis. Er rechnet die Auftragssumme zum damaligen Kurs um und rundet einmal auf volle Eurocent auf. Originalbeleg, Budgetverbrauch und Buchungen bleiben unverändert. Ein niedrigerer Endpreis belegt keine Erstattung.

## Ergebnis prüfen

Exitcode 0 bedeutet, dass die gelieferten Positionen und verfügbaren Nachweise übereinstimmen. Bei 2 ist eine Prüfung erforderlich. Bei 1 ist der Befehl ungültig oder die Prüfung fehlgeschlagen. Für die Organisation prüft der Abgleich Guthaben und Reservierungen gegen das [Buchungsjournal](../adr/0004-eur-ledger.md). Pro Auftrag prüft er Reservierung, Abbuchung und Freigabe. Die Freigabe eines reservierten Betrags belegt keine Erstattung durch den Anbieter.

| Befund                                                                         | Nächster Schritt                                                                                          |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `missing_invoice`, `missing_receipt`, `duplicate_invoice`, `duplicate_receipt` | Prüfe Zeitraum, Website und Original-IDs. Verrechne keine voneinander unabhängigen Positionen.            |
| `amount`, `fee`, `invoice_total`, `order_total`, `conversion`, `ceiling`       | Vergleiche Anbieterbetrag, enthaltene Gebühr, bestätigten Höchstbetrag und ursprünglichen Wechselkurs.    |
| `wallet`, `reservation`, `receipt`                                             | Prüfe Journal, Budgetreservierungen und Originalbelege.                                                   |
| `pending`, `unknown`, `batch_only`                                             | Wiederhole die Prüfung mit derselben Datei, sobald Belege vorliegen. Kaufe für die Klärung nichts erneut. |

## Grenzen des Nachweises

Verwende bei neuen Agentenaufrufen, Sichtbarkeitsprüfungen, Explorer-Antworten und Keyword-Recherchen die Original-ID des Anbieters als `externalId`. Jede Agentenrunde und jede separat abgeschickte Suche oder Folgefrage hat einen eigenen Beleg. Der Server vergleicht die SHA-256-Prüfsummen der exakten UTF-8-Kennungen. Prompts, Keywords, Antworten und API-Schlüssel werden dafür nicht benötigt. Als bestätigte USD-Kosten zählen nur gemeldete Beträge. Weder Tokenschätzungen noch EUR-Buchungen oder Preisobergrenzen ersetzen einen fehlenden Betrag. Älteren Einträgen können Kennung oder Betrag fehlen.

Nach einer unterbrochenen Keyword-Recherche kann der Worker über `id_list` kostenfrei einen Beleg anfordern. Die Abfrage nutzt einen separaten POST mit Zeitfenster. Nur ein eindeutiger Treffer mit passendem Tag, Endpunkt, ursprünglichen Anfragefeldern, endgültigem Status und Betrag innerhalb der Freigabe belegt die Kosten. Das verlorene Live-Ergebnis bleibt aus. Der Worker wiederholt den Kauf nicht. Bei der Sichtbarkeitsprüfung ist zusätzlich der passende endgültige Beleg aus `task_get` erforderlich. Hat der Listeneintrag 19 bis 24 Nachkommastellen, ist nur bei dieser Suche eine Differenz von höchstens 10⁻¹⁸ USD zum positiven Endbetrag zulässig. Der Abgleich verwendet den exakten Endbetrag. Für die Rechnungsdatei selbst gilt keine solche Toleranz.

Bei organischen Suchaufträgen kann die [Aufgabenliste](https://docs.dataforseo.com/v3/serp/id_list/) zunächst nur die Annahme mit dem Höchstpreis zeigen. Für den abschließenden Kostenabgleich liest der Worker bis zu 24 Stunden nach dem Versand. Das Zeitfenster für den ursprünglichen Auftrag bleibt eng. Nur ein abgeschlossener Auftrag mit passender Kennung und den ursprünglichen Auftragsdaten darf auch den Pfad des späteren Ergebnisabrufs tragen. Ein offener Status, eine mehrdeutige Zuordnung oder eine vollständig gefüllte Ergebnisseite genügt nicht für die Abrechnung.

Bei lokalen Rankings liegt nach einem Preisnachlass mitunter nur die Endsumme des Pakets vor. Einzelpreise bleiben dann ungeprüft. Nutze bei eindeutig belegten offenen Agentenabrufen die separate [Belegklärung](agent-reconciliation.md). Ein Vorgang, der in beiden Quellen fehlt, ist durch den Vergleich nicht erkennbar.

## Fehlende Rankings nachliefern

Im Eigenbetrieb mit dem in der Installation hinterlegten Direktkonto kann der Betreiber die [gespeicherten Aufgaben von DataForSEO](https://docs.dataforseo.com/v3/serp/google/organic/task_get/advanced/) bis 30 Tage nach Versand erneut lesen. Voraussetzung sind eine aktive Installation, ein abgeschlossener Einzelauftrag für Rankings oder Suchergebnisse, dieselbe Website, dasselbe Konto und weiterhin gültige Rechte. Verwende die interne Auftrags-ID aus dem Abgleich und prüfe die Website vor der Bestätigung.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$ORDER_ID" --confirm
```

Der einmalige Worker ruft fehlende Treffer per GET ab. Er sendet keine neue Bestellung und verändert weder die ursprüngliche Buchung noch das Ausgabenlimit. Sichtbar werden nur lückenlos belegte Positionen. Eine Teillieferung endet an der letzten verifizierten Position. Sie beweist keinen Rang außerhalb dieses Bereichs. Eine geänderte Suchanfrage ist kein Treffer für das bestellte Keyword. Kostenpflichtige Live-Abfragen ohne gespeicherte Aufgabe sind ausgeschlossen.

Mit `--review-all` prüft der Worker auch bereits übernommene Aufgaben. `checked` zählt auswertbare Rückmeldungen, `saved` neu gespeicherte Messungen, `partial` deren Teilmenge mit geringerer Tiefe und `unavailable` die weiterhin fehlenden Messungen. `adjusted` zählt neu belegte niedrigere Endpreise. `unconfirmed` zählt Aufgaben ohne bestätigten positiven Endbetrag. Ein kostenloser GET belegt keine Gutschrift. Gleiche anschließend den Abrechnungszeitraum erneut ab. Bei Verbindungsabbruch zuerst den gespeicherten Stand prüfen. Die Sperre einer abgebrochenen Prüfung läuft nach fünf Minuten aus.

## Fehlende Punkte und Endpreise einer Gebietsmessung nachliefern

Für eine bereits abgerechnete Gebietsmessung im Eigenbetrieb verwende die interne **Lauf-ID** aus dem Bereich `area` des Abgleichs. Die ID des Zeitplans und externe Ticketnummern sind dafür ungeeignet. Prüfe vorab Organisation, Workspace, Konto und Zeitraum. `--area` und `--review-all` schließen sich aus.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$AREA_RUN_ID" --area --confirm
```

Der Befehl bearbeitet genau einen vollständig versandten Lauf, der weniger als 30 Tage zurückliegt. Freigabe, Berechtigungen, ursprüngliches Direktkonto und Tarif müssen weiterhin gültig sein. Der Worker liest höchstens 100 ursprüngliche Tickets per GET. Fehlende Messpunkte haben Vorrang. Zusätzlich prüft er bereits gelieferte Punkte mit offenem Endpreis. Er ergänzt nur leere Stellen im ursprünglichen Messdokument. Bereits vorhandene Ränge, Messzeit, Originalbeleg, Budgetverbrauch und Zeitplan bleiben erhalten. Es gibt keinen erneuten Kauf, keinen Ersatzauftrag und keinen Folgetermin.

Der beim Kauf bestätigte Betrag begrenzt das Kostenrisiko. Bei `20100`, `40601` und `40602` steht das Ergebnis noch aus. Nach 24 Stunden enden die automatischen Abfragen. Auch bei einem GET-Betrag von null bleibt eine gültige Messung erhalten. Der Rechnungsabgleich bleibt offen, bis für alle Tickets ein Endpreis belegt ist.

Bei älteren Läufen ohne einzelne GET-Belege kannst du denselben Befehl auch nach vollständiger Lieferung verwenden. Jedes Originalticket muss zu seinem Messpunkt passen. Der ursprüngliche Paketbetrag muss der Summe der übermittelten Einzelpreise entsprechen. Ein früherer Rabatt ohne eindeutige Zuordnung bleibt ungeklärt. Bei reiner Preisprüfung bleiben das Messdokument und seine Version unverändert.

Nur eine passende Antwort mit `20000` und einem positiven Betrag bis zum bestätigten Kaufpreis belegt den Endpreis. Eine spätere Bestätigung wird einmalig und getrennt vom Original gespeichert. Ein abweichender Betrag kann einen belegten Endpreis nicht ersetzen. Führe anschließend den Rechnungsabgleich erneut aus. Er rechnet die Summe der bestätigten USD-Beträge einmal für den gesamten Auftrag um. Eine reine Preisprüfung erhöht `saved` nicht.

Bei unklarer Zuordnung bleibt die Stelle offen. Wenn nach dem Entfernen von URL-Parametern zwei Adressen zusammenfallen, endet die Messung direkt vor der zweiten Adresse. Fallen Rang 6 und 9 zusammen, bleiben die belegten Ränge 1 bis 8 erhalten. Der Wert `partial` zählt neu ergänzte Punkte unterhalb der bestellten Tiefe. `unavailable` zählt noch leere Stellen. Bei einem Abbruch den Stand des Laufs prüfen und die fünfminütige Sperre abwarten. Bei Bedarf denselben Befehl erneut ausführen.
