# Gesperrten Modellaufruf abrechnen

[English](../agent-reconciliation.md)

Der lokale Betreiber muss aktiver Eigentümer der Organisation mit Zugriff auf alle Workspaces sein. Dieser Befehl zeigt bis zu 50 ungeklärte Läufe eines Workspace.

```sh
node dist/cf.mjs agent-receipts --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID"
```

Ordne Lauf und Aufruf genau einem Originalbeleg des Anbieters zu. Prüfe Konto, Modell, Zeitpunkt (UTC in Millisekunden), Betrag und Währung. Die Referenz bezeichnet die lokale Reservierung. Ein ähnlicher Zeitpunkt allein reicht als Nachweis nicht aus. Lass die Reservierung offen, wenn die Zuordnung unklar ist, der ursprüngliche Tarif fehlt oder der Anbieter das Ergebnis nicht bestätigen kann. Löse dafür keinen weiteren Modellaufruf aus.

Speichere die folgenden fünf Angaben in einer privaten Datei `match.json`. Ersetze die Beispielwerte durch die genauen Kennungen und den USD-Betrag. Der Anbieter muss die Beleg-ID für diesen einzelnen Aufruf vergeben haben. Verwende `"outcome": "not_charged"` und `"amountUsd": "0"` nur bei ausdrücklich bestätigter Kostenfreiheit.

```json
{
  "runId": "<UUID des Laufs>",
  "ref": "<UUID des Aufrufs>",
  "externalId": "<Beleg-ID des Anbieters>",
  "outcome": "charged",
  "amountUsd": "0.10"
}
```

```sh
node dist/cf.mjs reconcile-agent --home "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$ORIGINAL_FILE" --confirm < match.json
```

Bewahre das Original geschützt auf. Die CLI berechnet pro Aufruf die Prüfsumme eines einzelnen Belegs mit höchstens 16 MiB. Der Betreiber prüft Echtheit und Inhalt manuell. Die Prüfsumme identifiziert die Datei. Sie bestätigt nicht den Aussteller. Das Journal enthält Prüfsumme, Zuordnung, Betreiber, Zeitpunkt und Beträge. Die Originaldatei bleibt lokal.

Das Ergebnis zeigt die Betreiberkosten des Aufrufs und die Kundenkosten des gesamten Laufs einschließlich früherer Runden in Cent. Der Lauf endet als fehlgeschlagen. Dieselbe Zuordnung mit derselben Datei liefert beim Wiederholen `same`. Bei widersprüchlichen Angaben, erneut verwendeten Beleg-IDs oder Überschreitung einer Reservierung bleibt diese offen.

## Automatischer Abgleich eines geprüften Originals

Verwende agent-receipts mit --receipt FILE --confirm erst nach Prüfung des Ausstellers und der eindeutigen Aufruf-ID. Das Original muss genau diese JSON-Zeichenketten enthalten (UTF-8, maximal 4096 Bytes): organization, workspace, accountId, model, ref, externalId, currency (USD), outcome und amountUsd. Ergänze lokale IDs niemals selbst. Der Abgleich übernimmt runId aus der Liste offener Aufrufe. Bei fehlenden oder mehrdeutigen Nachweisen bleibt die Reservierung offen. Nach der Abrechnung findet eine erneute Zustellung keinen offenen Treffer mehr.

Bei neuen OpenRouter-Antworten enthält `externalIdSha256` die SHA-256-Prüfsumme der ursprünglichen Generierungs-ID in UTF-8. In `reportedUsd` steht der vom Anbieter gemeldete Betrag, sofern vorhanden. Vorhandene Angaben müssen mit dem nachgereichten Beleg übereinstimmen, auch wenn zwei unterschiedliche Beträge auf denselben Cent gerundet werden. Die lokale `ref` wird nie mitgesendet. Mit der Prüfsumme allein ist keine Statusabfrage beim Anbieter möglich. Bei verlorener Antwort belegen Zeitstempel, Werkzeug-IDs und Kosten die Zuordnung nicht. Nutze für reguläre Rechnungen den [Rechnungsabgleich](rechnungsabgleich.md).
