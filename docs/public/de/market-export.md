# Daten exportieren und weitergeben

Keywords, Rankings und Backlinks lassen sich als Kunden-PDF, als Zusammenfassung auf einer Seite, als Excel-Datei, als CSV-Datei oder als Tabelle für die Zwischenablage exportieren. Wähle **Exportieren**. Für einzelne Zeilen markierst du sie zuerst.

## Einen Export erstellen

Wähle die Auswahl, die aktuelle Seite oder alle Treffer. Seiten ohne Tabelle exportieren alle Zeilen. In der Domain-Übersicht steht **Exportieren** im Fenster der Keywords, zum Beispiel für eine einzelne Seite oder die Keyword-Lücke. Ist ein Ordner oder eine Seite gewählt, enthält der Export nur deren Zeilen und nennt Teil und Auszug.

- PDF. Es öffnet sich das Druckfenster des Browsers, wähle dort das Speichern als PDF. Das Dokument trägt das Branding deiner Berichte oder den Namen der Organisation. Bei mehr als 500 Zeilen listet es die ersten 100, wenn du nicht mehr auswählst. Kennzahlen und Diagramme rechnen immer mit allen gewählten Zeilen.
- Excel und Zwischenablage verwenden die Sprache der App. Text, den eine Tabellenkalkulation als Formel lesen könnte, bleibt Text.
- CSV-Dateien behalten feste Spaltennamen, Codes und UTC-Zeiten.
- Zeigst du Links, verweisende Domains oder Ankertexte der zweiten Quelle an, speichert **Exportieren** alle Treffer als CSV in deiner Sortierung. Das gilt auch für gespeicherte Seiten, die du noch nicht geöffnet hast. Du kaufst dabei nichts. Wechselt die Liste beim Export, lade sie neu und versuche es noch einmal.
- Unter **Backlinks** → **Chancen** speicherst du die gezeigte Liste als CSV: fehlende Domains mit ihrem Filter, verlorene Domains oder eigene Seiten.
- Exporte der Keyword-Datenbank lassen Spalten ohne einen einzigen Wert weg. Dazu kommt je Monat der letzten zwölf Monate eine Spalte mit den Suchen.

Ein Dokument aus einer Auswahl, einer Seite oder einer gefilterten Tabelle nennt sich Ausschnitt. Kennt der Anbieter mehr Zeilen, als gekauft wurden, nennt das Dokument die Gesamtzahl. Den Stil wählen Inhaber und Admins unter **Einstellungen** → **Organisation** → **Exporte**: **Arbeitsliste**, **Präsentation** oder **Bericht**.

## Wer gekaufte Daten weitergeben darf

Vor jedem Export prüft der Server, ob die Daten die App verlassen dürfen. Ist ein Teil nicht erlaubt, entsteht keine Datei. Eigene Importe, kostenlose Linklisten und Werte aus Search Console und Webanalyse brauchen keine Freigabe.

Im Eigenbetrieb darf eine angemeldete Person Daten exportieren, die über das eigene Konto des Betreibers gekauft wurden. Für den Zugriff über API oder MCP bestätigt der Admin einmal, dass der Vertrag mit dem Anbieter das erlaubt, mit einem [Haken im Fenster des Anbieters](providers.md#verbundene-programme). Für die Wiederverwendung bei einer anderen Website und für Daten eines gehosteten Dienstes braucht der Betreiber eine Freigabe, die zur Vereinbarung mit dem Anbieter passt.

Daten aus [Connect](connect.md#programme-berichte-und-exporte) brauchen keine eigene Freigabe. Crawl Foundry nennt, was seine Vereinbarung erlaubt, und deine Installation richtet sich danach.

Wer Daten sieht, kann sie auch aus dem Browser kopieren. Eine zurückgezogene Freigabe holt Kopien nicht zurück. Begrenze deshalb Mitgliedschaften und geteilte Berichte.

Antworten aus den Apps von ChatGPT und Gemini sind ebenfalls gekaufte Daten und folgen denselben Regeln.

## Eine Freigabe als Betreiber hinterlegen

Prüfe zuerst, ob die schriftliche Vereinbarung mit dem Anbieter die Nutzung abdeckt. Der Befehl speichert nur einen Fingerabdruck der Datei. Die Vereinbarung beurteilen kann er nicht.

```sh
node dist/cf.mjs approve-supplier --home DIR --receipt AGREEMENT_FILE --confirm < scope.json
node dist/cf.mjs revoke-supplier --home DIR --grant APPROVAL_ID --confirm
```

Der erste Befehl liefert die Kennung und das Ablaufdatum. `scope.json` enthält alle diese Felder.

| Feld                            | Wert                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `epoch`, `mode`                 | Kennung und Betriebsart der Installation, `selfhost` im Eigenbetrieb                                                                             |
| `organizationId`, `workspaceId` | Organisation und Website, aus der die Daten stammen                                                                                              |
| `supplier`, `accountHash`       | `dataforseo` und der 64-stellige Fingerabdruck des Kontos aus dem ursprünglichen Auftrag, im Feld `scope_key`                                    |
| `product`                       | Genaues Produkt, zum Beispiel `domainSnapshot`, `marketLinks`, `keywordMetrics` oder `organic`                                                   |
| `channel`                       | `api`, `mcp`, `report`, `export`, `reuse` oder `app`                                                                                             |
| `recipient`                     | Bei `api` und `mcp` der Zugriffsschlüssel, bei `report` und `export` der Kunde, bei `reuse` die Zielwebsite, bei `app` die ursprüngliche Website |
| `reference`                     | UUID, die du der Vereinbarung gibst                                                                                                              |
| `expiresAt`                     | Ende in UTC-Millisekunden, höchstens 24 Stunden im Voraus                                                                                        |

`organic` umfasst die Ergebnisseiten gespeicherter Keywords, nachgeschlagene Ergebnisseiten und deren Verlauf über zwölf Monate.

Eine Freigabe wird nie automatisch verlängert und gibt niemandem Zugriff oder das Recht zu kaufen. Nach einer Wiederherstellung gilt sie nicht mehr.
