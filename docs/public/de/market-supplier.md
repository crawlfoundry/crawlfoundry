# SEO-Daten einkaufen

Rankings, Suchergebnisse, Keyword-Kennzahlen, Domainanalysen und Backlinks kommen von DataForSEO. Im Eigenbetrieb kannst du [Connect](connect.md) oder dein eigenes Anbieterkonto nutzen. Dein Konto [trägst du unter **Einstellungen** → **Betreiber** → **Anbieter** ein](providers.md). [Keyword-Kennzahlen kann auch SE Ranking liefern](providers.md#zwei-anbieter-für-seo-daten). Diese Seite erklärt Angebote und Belege, das Konto in einer Datei und den Anschluss eines eigenen Gateways.

Kläre vorher, ob du die Ergebnisse für den Kunden speichern darfst. Bei eigenem Zugang vergleiche die [Preise deines Kontos](https://docs.dataforseo.com/v3/appendix/user_data/) mit dem ersten Angebot.

## DataForSEO in der Cloud

Öffne **Einstellungen → Betreiber → Anbieter → SEO-Daten für die Cloud**. Der Status zeigt, ob die App einen Tarif erhalten hat. Der Marktdienst verwahrt das Passwort. Bereite die [Cloud-Tarifdatei](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md#enable-keyword-metrics) für das genehmigte Konto vor. Für ein gemeinsames DataForSEO-Konto wähle **Ein Zugang für Cloud und Connect**. Beide Dienste teilen dann Guthaben und Passwort. Du legst die Limits und Freigaben weiterhin getrennt fest.

1. Öffne ein privates Betreiberterminal im geschützten Profilordner auf Linux (Modus 0700, Dateien 0600). Setze `PROFILE` auf den absoluten Pfad zu diesem Ordner und starte den angezeigten Befehl im Verzeichnis von `cf.mjs`. Für ein einzelnes Cloud-Konto muss `cloud-card` vorliegen. Für SE Ranking enthält `cloud-ranking-terms` ausschließlich `account`, `basis`, `credits` und `eurPer1000Units` aus der Vereinbarung.
2. Kopiere den Einmalcode ausschließlich aus diesem Terminal. Trage in der App den Code und die neuen API-Daten ein. Die Seite verschlüsselt die Eingaben lokal. Füge nur die verschlüsselte Antwort im selben Terminal ein. Schließe das Fenster nach dem Wechsel.
3. Das Werkzeug schreibt eine neue Datei mit der Endung `.next`. Es ersetzt keine aktive Datei. Prüfe Ziel und Konto. Sichere den bisherigen Stand und prüfe die Rücksicherung vor der Freigabe. Beim gemeinsamen Zugang entsteht `dataforseo.next`. Bereite daraus [beide Dienstprofile](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md#enable-keyword-metrics) vor. Für ein einzelnes Cloud-Konto übernimm die geprüfte Datei als `cloud-supplier` und wende die **vollständige** Anbieterauswahl mit `cloudMetrics` an. Erhalte bestehende Quellen. Für SE Ranking verwende die vorbereitete Datei für die unten beschriebene Preisvorschau. Ein Kauf erfordert eine eigene Bestätigung.

## Anbieterzugang für Connect

Öffne **Einstellungen → Betreiber → Crawl Foundry Connect**. Für einen gemeinsamen Zugang gilt die Anleitung oben. Für einen eigenen Zugang verwende das private Verkaufsprofil `connect-relay` und den passenden Einmalcode für Connect. Der Ablauf entspricht dem [Wechsel in der Cloud](#dataforseo-in-der-cloud). Der Wechsel behält die Kontozuordnung, die Signatur und die übrigen Anbieter bei. Übernimm die geprüfte Datei erst nach der Sicherung und starte den Dienst kontrolliert neu. Für die Ersteinrichtung oder den Wechsel des Einkaufskontos brauchst du ein [freigegebenes Verkaufsprofil](https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/cloud-operator.md). Im reinen Kopplungsbetrieb ist kein Verkauf eingerichtet.

## Berichte ohne Treffer

Bestätigt der Anbieter, dass es keine Treffer gibt, speichert Crawl Foundry den leeren Bericht. Der Abruf kann trotzdem Geld kosten. Solange der Bericht aktuell ist, kannst du ihn ohne erneuten Kauf nutzen. Liefert der Anbieter Treffer ohne Gesamtzahl, siehst du diese Treffer trotzdem.

## Wenn ein Abruf scheitert

Lehnt der Anbieter den Zugang ab oder reicht das Guthaben nicht, kannst du als Betreiber den Anbieter aus der Meldung öffnen. Zeige auf den Link, um den Namen zu sehen. Auch nach einem Wechsel führt der Link zum Anbieter des Auftrags. Ihn sieht nur der angemeldete Betreiber der Installation, und nur bei Käufen über das eigene Konto.

## Keyword-Kennzahlen von SE Ranking in Cloud und Connect

Verwende als Betreiber je Kanal ein eigenes Konto und einen eigenen Schlüssel. Lass die private Datei und die Vereinbarung auf deinem Server. Für Cloud brauchst du den Marktdienst der Cloud. Hinterlege für Connect im privaten Betreiberzugang `connect-relay` unter `seranking` die Felder `account` und `apiKey`. Setze das Monatslimit mit `limit-connect`. Kunden erhalten nur den bestätigten Tarif und die angefragten Werte.

1. Lege eine private JSON-Datei an mit `account` (fester Kontoname), `apiKey`, `eurPer1000Units` (positiver Eurobetrag als Text mit bis zu sieben Nachkommastellen), `basis` und `credits` (positive ganze Zahl). Trage die vereinbarten Punkte je beantwortetem Abruf (`export`) oder je zurückgegebenem Keyword einschließlich ausdrücklich fehlender Werte (`row`) ein. Lass den Verkauf geschlossen, wenn keine der Regeln bestätigt ist.
2. Der erste Befehl zeigt kostenlos den Preis. Ergänze `maximumCents` und `validUntil` aus der Vorschau in deiner privaten Datei. Der zweite Befehl kauft auf deine Rechnung Kennzahlen für ein Keyword in Deutschland. Bei Erfolg werden Verbrauch, Preis und Beleg gespeichert und der Verkauf geschlossen. Kläre eine fehlende Antwort vor einem neuen Abruf mit dem Anbieter.
3. Erfasse die schriftliche Vereinbarung für `seranking`, den Kanal, den zurückgegebenen `accountHash`, das Produkt `keywordMetrics` und die Nutzung `wallet`. Für Connect brauchst du zusätzlich `connect`, `app` und `export`. Öffne den Verkauf ausdrücklich. Für Connect gibst du in beiden Probebefehlen, der Vereinbarung und beim Öffnen `connect` an.

```sh
node cf.mjs probe-seranking --home DIR --channel cloud < private.json
node cf.mjs probe-seranking --home DIR --channel cloud --confirm < private.json
node cf.mjs record-agreement --home DIR --receipt FILE --confirm < agreement.json
node cf.mjs open-sales --home DIR --channel cloud --supplier seranking --confirm
```

Schließe den Verkauf vor einem Wechsel von Schlüssel, Konto oder Preis mit `close-sales`. Wiederhole die Probe und öffne den Verkauf erneut. Für ein neues Konto brauchst du eine eigene Vereinbarung. Der Höchstbetrag wird einmal reserviert. Es zählen nur belegte Antworten mit 50 % Aufschlag in Cloud oder 40 % in Connect, einmal auf volle Cent aufgerundet. Der Rest fließt zurück. Unklare Abrufe werden nie erneut gesendet. Nach 24 Stunden wird die Reservierung freigegeben. Änderungen am Kontostand gelten nie als Beleg.

## Angebot und Kauf

Sieh zuerst nach gespeicherten Ständen und [lizenzierten Daten](market-library.md), denn jede Aktualisierung kostet den vollen Betrag, auch wenn sich nichts geändert hat. Ein Angebot reserviert kein Geld. Es zeigt Grundpreis, Stückpreis, Menge, Schätzung und Zahler und gilt höchstens fünf Minuten.

- In der Cloud zahlst du aus dem Guthaben deiner Organisation. Mit Connect zahlst du aus dem Guthaben bei Crawl Foundry. In beiden Fällen zahlst du höchstens den angezeigten Betrag.
- Mit deinem eigenen Zugang stellt dir der Anbieter den Abruf direkt in Rechnung. Der Eurobetrag ist eine Schätzung für dein Budget, zu deinem Wechselkurs auf volle Cent aufgerundet. Beim Anbieter gibt es keine Preisobergrenze je Abruf.
- Bei einem Testabruf zahlst du kein echtes Geld. Auch nach einem Wechsel zeigt der Beleg, wer beim Kauf gezahlt hat.
- Zeilenzahlen sind Obergrenzen. Ranking-Keywords bestellen ab Werk 500 Zeilen, andere Listen 100, der Domain-Verlauf 18 Monate und der Linkverlauf 12 Monate. Darüber hinaus wird nie automatisch nachgeladen.
- Unmittelbar vor dem Versand prüft Crawl Foundry Preise und Guthaben des Kontos. Passt etwas nicht, stoppt der Auftrag, bevor er etwas kostet.
- Das Tageslimit richtet sich nach dem UTC-Tag. Für Keyword-Aufträge gilt zusätzlich ein Limit über die letzten 24 Stunden. Ein neuer Auftrag kann deshalb gesperrt sein, obwohl der Tag noch Budget hat.
- Ein Zeitplan läuft wöchentlich oder monatlich mit 2 bis 12 Läufen. Er braucht eine eigene Freigabe mit Höchstbetrag je Lauf und insgesamt. Du kannst ihn jederzeit pausieren oder beenden. Bereits gesendete Abrufe werden noch berechnet.

Rankings werden mit einer Tiefe von 10 bis 100 Positionen in Zehnerschritten gekauft. Google zeigt manchmal weniger Ergebnisse. Die Seite zeigt dann die wirklich gemessene Tiefe.

Neue Ranking-Aufträge und Zeitpläne bezahlen je Keyword außerdem eine weitere Ergebnisseite als Schutz vor gekürzten Listen. Verschwindet ein Keyword plötzlich, wird es unter Umständen ein zweites Mal gemessen. Das Angebot nennt beides als eigene Posten, der Höchstbetrag enthält sie. Eine zweite Messung, die nicht nötig ist, kostet nichts.

## Nach einer Unterbrechung

Öffne **Alle Aufträge** und sieh dir den ursprünglichen Auftrag an. Crawl Foundry sendet eine bezahlte Anfrage nie doppelt. Die folgenden Kosten gelten für deinen eigenen Anbieterzugang. In der Cloud und mit Connect zahlst du nur für gelieferte Daten.

| Stand                          | Kosten                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vor dem Versand gestoppt       | Keine                                                                                                                                                      |
| Beleg gefunden, Daten verloren | Der Betrag bleibt und die Lieferung gilt als fehlgeschlagen.                                                                                               |
| Kein Beleg                     | Unbekannt. Das Budget bleibt höchstens 24 Stunden reserviert. Danach zählt der Höchstbetrag als ausgegeben, bis der Beleg [geprüft](invoice-check.md) ist. |

Der Dienst sucht bis zu 30 Tage nach verspäteten Belegen. Solange das Budget reserviert ist, lassen sich dieselben Daten nicht noch einmal kaufen. Danach geht es mit einem neuen Angebot. Der Anbieter kann den ursprünglichen Auftrag trotzdem noch berechnen, du zahlst dann womöglich doppelt. Kläre den ursprünglichen Auftrag, bevor du das Konto wechselst. Trage das Konto nach einer Wiederherstellung neu ein.

## Konto in einer Datei

Verwende eine Datei, wenn das Konto nur für eine Website oder nur für einzelne Datenarten gelten darf. Ein unter **Anbieter** gespeichertes Konto hat Vorrang. Speichere die Datei als `DIR/market-supplier.json` mit Modus 0600 und höchstens 16 KiB und ergänze `"external": true` und `"marketSupplier": true` in deiner [Auswahl der Quellen](providers.md#quellen-mit-einer-privaten-datei-wählen). Alle folgenden Werte sind Beispiele.

```json
{
  "provider": "dataforseo",
  "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
  "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
  "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
  "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
  "keepCopy": true,
  "login": "operator@example.invalid",
  "password": "replace-locally",
  "priceVersion": 1,
  "validUntil": 1798761600000,
  "dailyBudgetCents": 500,
  "eurPerUsd": "0.95",
  "keywords": true,
  "domainSnapshot": { "rows": 50 },
  "marketLinks": { "rows": 50 }
}
```

- `grantId` ist eine eigene UUID für die Erlaubnis, die Daten zu speichern. Behalte sie und den Login, wenn du das Passwort wechselst.
- `keywords` erlaubt Kennzahlen, Suchergebnisse und geplante Rankings. `domainSnapshot` erlaubt Domainanalysen, `marketLinks` Backlinks, jeweils mit 1 bis 1.000 Zeilen je Auftrag. Lass weg, was nicht erlaubt ist. KI-Antworten von Google gibt es mit einer Datei nicht. Dafür muss das Konto unter **Anbieter** stehen. Antworten aus den Apps von ChatGPT und Gemini gibt es nicht, solange eine Datei eingerichtet ist, auch nicht neben einem Konto unter **Anbieter**.
- Ab `validUntil`, angegeben in UTC-Millisekunden, gibt es keine neuen Aufträge. Prüfe vor einer Verlängerung die Preise und erhöhe `priceVersion`, wenn sie sich ändern.

Führe nach einer Änderung den Befehl `providers` erneut aus und prüfe `services.market` in der Statusausgabe. Kläre vorher offene Aufträge.

## Antworten aus den Apps

Sind die KI-Antworten eingeschaltet, bestellt das Konto unter **Anbieter** auch Antworten aus den Apps von ChatGPT und Gemini für geplante Läufe. Vor jeder Bestellung liest Crawl Foundry kostenlos die Preisliste des Kontos. Sie muss 0,0012 US-Dollar je Frage in der normalen Warteschlange und 0,0024 US-Dollar mit Vorrang nennen. Bei einem anderen Preis oder einer unlesbaren Liste wird nichts bestellt. Die Fragen warten höchstens sechs Stunden und kosten nichts. Eine Vereinbarung für den gehosteten Dienst nennt dieses Produkt `visibility_app`.

## Eigenes Gateway

Ein eigenes Gateway kann Marktdaten im Format von Crawl Foundry liefern. Die Datei enthält dann `origin` (HTTPS), `bearer` und `simulated` statt `provider`, `login`, `password` und `eurPerUsd`. `domainSnapshot` und `marketLinks` brauchen zusätzlich `maximumCents`.

```http
POST /v1/market/orders HTTP/1.1
Authorization: Bearer <secret>
Idempotency-Key: <order UUID>
Content-Type: application/json

{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": { "engine": "google", "market": "AT", "language": "de", "device": "mobile", "location": "Wien" },
  "from": "2025-03-01",
  "to": "2025-03-31",
  "keepCopy": true,
  "priceVersion": 4,
  "maximumCents": 75,
  "rows": 200
}
```

Die UUID des Auftrags ist zugleich der `Idempotency-Key` und bleibt bei jedem Versuch gleich. `GET /v1/market/orders/{id}` liest den Stand. Antworte mit genau einem JSON-Objekt.

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "pending" }
```

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "failed", "chargedCents": 0 }
```

```json
{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "state": "complete",
  "chargedCents": 57,
  "priceVersion": 4,
  "keepCopy": true,
  "body": {
    "kind": "domainSnapshot",
    "domain": "shop.example",
    "market": {
      "engine": "google",
      "market": "AT",
      "language": "de",
      "device": "mobile",
      "location": "Wien"
    },
    "date": "2025-03-31",
    "origin": "snapshot",
    "source": "Example",
    "depth": 10,
    "partial": true,
    "total": 7,
    "rows": [{ "phrase": "Rosen", "organic": [{ "position": 3, "url": "https://shop.example/rosen" }] }]
  }
}
```

Domain, Markt und Zeitraum müssen zum Auftrag passen, der Inhalt darf bis zu 2 MiB groß sein und `partial` kennzeichnet unvollständige Daten. `chargedCents` ist ein ganzer Betrag innerhalb des freigegebenen Höchstbetrags.
