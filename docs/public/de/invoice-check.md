# Anbieterrechnungen prüfen

Als Betreiber einer Installation kannst du vergleichen, was Anbieter berechnet haben und was Crawl Foundry gebucht hat. Die Prüfung liest nur. Sie ruft nie einen Anbieter auf und ändert nie einen Betrag. Du musst aktiver Inhaber der Organisation mit Zugriff auf alle ihre Websites sein und die Installation muss laufen.

## Rechnung vorbereiten

Lege eine UTF-8-Datei mit allen Zeilen des Anbieters für den Zeitraum an, auch mit fehlgeschlagenen Abrufen, die berechnet wurden. Die Werte sind Beispiele.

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

- `provider` ist `dataforseo`, `openai`, `gemini`, `anthropic`, `perplexity` oder `openrouter`.
- `externalId` ist die ursprüngliche Kennung der Aufgabe oder Antwort beim Anbieter. Leite sie nie aus Datum oder Betrag ab. Eine Aufgabe für mehrere Keywords ist eine Zeile.
- `fromMs` zählt mit, `untilMs` nicht mehr, beides in UTC-Millisekunden. Entscheidend ist der Zeitpunkt des Auftrags, nicht der des Belegs.
- Beträge sind genaue Dezimalzahlen einschließlich Grundpreis. Gib `baseFeeUsd` nur an, wenn der Anbieter ihn einzeln ausweist. Lass Einzahlungen weg.
- Prüfungen unter [Werkzeuge](tools.md), die zu keiner Website gehören, brauchen eine eigene Datei. Ergänze `"checks": true` und nenne als `workspace` eine beliebige Website der Organisation. Die Datei enthält dann nur die Zeilen dieser Prüfungen.
- Käufe aus deinem [Guthaben bei Crawl Foundry](connect.md) erscheinen nicht. Dafür stellt dir kein Anbieter eine Rechnung, du findest sie unter **Einstellungen** → **Betreiber** → **Anbieter** → **Connect**.
- Eine Prüfung umfasst höchstens 31 Tage, 500 Aufträge, 5.000 Zeilen und 2 MiB.

## Prüfung ausführen

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$INVOICE_FILE"
```

Der Rückgabewert 0 bedeutet, dass alles übereinstimmt, 2, dass etwas zu prüfen ist, und 1, dass der Befehl gescheitert ist. Halte Datei und Ausgabe privat.

| Befund                                                                         | Was zu tun ist                                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `missing_invoice`, `missing_receipt`, `duplicate_invoice`, `duplicate_receipt` | Prüfe Zeitraum und ursprüngliche Kennungen. Verrechne nie Zeilen, die nicht zusammengehören. |
| `amount`, `fee`, `invoice_total`, `order_total`, `conversion`, `ceiling`       | Vergleiche Betrag, Grundpreis, freigegebenen Höchstbetrag und den damaligen Wechselkurs.     |
| `row_amount`                                                                   | Der Betrag passt nicht zur Zahl der gelieferten Zeilen.                                      |
| `wallet`, `reservation`, `receipt`                                             | Vergleiche Buchungen und Reservierungen mit dem Originalbeleg.                               |
| `pending`, `unknown`, `batch_only`                                             | Wiederhole die Prüfung, sobald ein Beleg vorliegt. Kaufe zur Klärung nie noch einmal.        |

Nur vom Anbieter gemeldete Beträge gelten als belegt. Schätzungen und reservierte Höchstbeträge füllen nie eine Lücke. Älteren Einträgen kann eine Kennung oder ein Betrag fehlen, sie bleiben dann offen. Bestätigt der Anbieter später einen niedrigeren Endpreis, rechnet die Prüfung damit. Eine Erstattung belegt das nicht.

## Verkäufe an verbundene Installationen prüfen

Verkauft deine Installation über [Connect](connect.md) an andere, stehen auch deren Käufe auf deiner Anbieterrechnung. Jede Verbindung wird für sich geprüft, und nur für die Organisation, deren aktiver Inhaber du bist.

1. Starte die Prüfung zuerst ohne Verbindung. `connections` nennt jede Verbindung der Organisation, die im Zeitraum gekauft hat, mit ihrer Kennung in `grant` und ihrem Namen.
2. Lege für jede Verbindung eine eigene Datei nur mit ihren Zeilen an und trage ihre Kennung zusätzlich als `grant` ein.
3. Starte die Prüfung mit `--grant`.

```sh
node dist/cf.mjs check-invoice --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --receipt "$INVOICE_FILE"
```

- Ein Auftrag kann mehrere Antworten enthalten. Er erscheint einmal, mit einem Anbieterposten je Antwort und einem Preis, der erst für die Summe gerundet wird.
- Lass Posten ohne Kosten weg. Nimm alle Antworten auf, die dir der Anbieter berechnet hat. Bei Texten und Agentenläufen zahlt der Käufer auch bei einem frühen Abschluss nur für abgeholte Antworten.
- Ein Auftrag mit unbekanntem Ausgang steht auf `pending`. Taucht dazu eine Zeile in der Rechnung auf, erscheint sie als `missing_receipt`, weil ihre Kennung nie angekommen ist.
- Getrennte und erneuerte Verbindungen bleiben prüfbar, auch nach einem Schlüsselwechsel. Hat eine erneute Verbindung eine neue Kennung bekommen, nennt `connections` beide.

## Fehlende Ergebnisse abholen

Ist die Verbindung abgebrochen, hat der Anbieter das Ergebnis oft noch. Dieser Befehl holt es bis zu 30 Tage lang ab. Er kauft nichts und ändert kein Limit. Übernimm die vollständige `ref` des Auftrags aus der Ausgabe der Prüfung.

```sh
node dist/cf.mjs redeliver --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --order "$ORDER_REF" --confirm
```

| Eintrag in `source` | Option         | Wirkung                                                                                           |
| ------------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| `keyword`           | keine          | Holt fehlende Rankings und Suchergebnisse ab.                                                     |
| `keyword`           | `--review-all` | Prüft auch vorhandene Ergebnisse und ihre Endpreise.                                              |
| `area`              | `--area`       | Füllt fehlende Punkte einer Rankingkarte und prüft ihre Preise.                                   |
| `discovery`         | `--discovery`  | Findet nur den Betrag. Das Ergebnis einer Keyword-Recherche lässt sich nicht noch einmal abholen. |

`saved` zählt neue Messungen, `partial` unvollständige, `unavailable` verbleibende Lücken und `unconfirmed` Beträge ohne Beleg. Das ursprüngliche Konto und seine Freigabe müssen noch gelten. Vorhandene Messungen werden nie überschrieben. Wurde der Befehl unterbrochen, warte fünf Minuten und sieh dir zuerst den Auftrag an. Wiederhole danach die Prüfung für den Zeitraum.

## Einen offenen Agentenaufruf klären

Stoppt die Cloud eine Agentenanfrage vor dem Versand und entstehen auf beiden Seiten keine Kosten, prüft der Abgleich die Freigabe des reservierten Guthabens. Er erwartet dafür keinen Anbieterbeleg. Jede Rechnungszeile ohne passenden Beleg erscheint weiterhin als `missing_receipt`.

Ging die Antwort des Modellanbieters verloren, bleibt der Betrag reserviert. Liste bis zu 50 offene Läufe einer Website auf.

```sh
node dist/cf.mjs agent-receipts --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID"
```

Suche beim Anbieter genau einen Beleg, bei dem Konto, Modell, Zeit und Betrag passen. Eine passende Zeit allein genügt nicht. `externalIdSha256` ist der SHA-256-Wert der ursprünglichen Kennung, `reportedUsd` der gemeldete Betrag, beides soweit bekannt. Lass den Betrag im Zweifel reserviert. Speichere die Zuordnung als `match.json`.

Bei `walletSale: true` gib zusätzlich das geprüfte Konto (`accountId`) und Modell (`model`) an. Nach 24 Stunden zahlt der Kunde 0 €. Der Betrag beim Betreiber bleibt reserviert.

```json
{
  "runId": "<run UUID>",
  "ref": "<call UUID>",
  "externalId": "<provider receipt ID>",
  "outcome": "charged",
  "amountUsd": "0.10"
}
```

```sh
node dist/cf.mjs reconcile-agent --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$ORIGINAL_FILE" --confirm < match.json
```

Verwende `"outcome": "not_charged"` mit `"amountUsd": "0"` nur, wenn der Anbieter das ausdrücklich bestätigt. Das Original darf bis zu 16 MiB groß sein und bleibt bei dir, gespeichert wird nur sein Fingerabdruck. Der Lauf endet danach als fehlgeschlagen. Dieselbe Zuordnung ein zweites Mal liefert `same`. Widersprüchliche Belege und Beträge über der Reservierung ändern nichts.

Ist das Original selbst eine JSON-Datei mit genau den Feldern `organization`, `workspace`, `accountId`, `model`, `ref`, `externalId`, `currency`, `outcome` und `amountUsd`, findet `agent-receipts` mit `--receipt FILE --confirm` den passenden Lauf selbst. Ergänze diese Felder nie eigenhändig in einer Datei.
