# REST-API

Die REST-API gibt eigenen Programmen dieselben Daten und Aktionen wie [MCP](mcp.md). Auf dem Rechner mit der Standardinstallation erreichst du sie unter `http://127.0.0.1:3100/api/v1`. Bei einer öffentlichen Installation verwendest du ihre HTTPS-Adresse, zum Beispiel `https://seo.example.org/api/v1`.

Das vollständige und immer aktuelle Verzeichnis ist das OpenAPI-3.1-Dokument deiner Installation: `GET /api/v1/openapi.json`, auf Deutsch mit `?lang=de`. Es braucht keinen Schlüssel. Die meisten Werkzeuge für APIs können es einlesen.

## Einen Schlüssel holen

Du musst Inhaber der Organisation sein und dort mindestens eine aktive Website haben. Hast du diesen Schritt bei der Einrichtung übersprungen, [lege zuerst eine Website an](getting-started.md#den-ersten-crawl-starten). Ein abgeschlossener Crawl ist dafür nicht nötig.

1. Öffne **Einstellungen → Agenten und API → API-Schlüssel** und wähle **Schlüssel anlegen**.
2. Wähle die [Reichweite](mcp.md#reichweite-wählen), die [Rechte](mcp.md#rechte-wählen) und wann der Schlüssel abläuft: nach 30 Tagen, 90 Tagen, einem Jahr oder nie.
3. Kopiere den Schlüssel und lege ihn im geschützten Speicher deines Programms ab. Er wird einmal angezeigt und beginnt mit `cfk_`.

Lege für die Bash-Beispiele im Texteditor die Datei `.crawlfoundry-header` in deinem persönlichen Verzeichnis an. Speichere sie außerhalb deines Projekts und erlaube nur dir den Zugriff (Dateirechte `600`). Schreibe in eine einzige Zeile `Authorization: Bearer`, ein Leerzeichen und deinen Schlüssel. So erscheint der Schlüssel weder in der Befehlszeile noch im Shell-Verlauf. Lösche die Datei nach den Beispielen.

Führe den Befehl auf dem Rechner mit der Installation aus. Bei einem anderen Port oder einer eigenen Domain setze `api` auf die geprüfte Adresse deiner eigenen API. Für diese Anfrage genügt das Leserecht für Websites.

```bash
api='http://127.0.0.1:3100/api/v1'
curl --disable -H "@$HOME/.crawlfoundry-header" "$api/sites"
```

Suche deine Domain in `data.items`. Setze `siteId` für die weiteren Beispiele auf die `id` dieses Eintrags. Für eine [eigene MCP-Adresse pro Kunde](mcp.md#reichweite-wählen) brauchst du `customer.id` aus derselben Zeile. Ist die Verbindung an einen Kunden gebunden, steht seine ID in `data.customer.id`.

Höchstens 20 aktive Verbindungen können einen Kunden erreichen. Schreib einen Schlüssel nie in eine Adresse, einen Chat oder deinen Quellcode.

## Pfade

| Pfad                       | Erreicht                                  |
| -------------------------- | ----------------------------------------- |
| `/api/v1/sites`            | Die Websites und Rechte dieser Verbindung |
| `/api/v1/sites/{siteId}/…` | Eine Website, zum Beispiel `/keywords`    |
| `/api/v1/knowledge/…`      | Eingebautes SEO-Wissen und Anleitungen    |

`GET` liest, `POST` legt an oder startet, `PATCH` ändert, `PUT` ersetzt ein Ganzes, `DELETE` legt in den Papierkorb.

Diese Teile sind heute offen. Weitere Bereiche folgen und erscheinen im OpenAPI-Dokument.

| Pfad unter der Website                                     | Inhalt                                                      |
| ---------------------------------------------------------- | ----------------------------------------------------------- |
| `/overview`                                                | Kennzahlen je Bereich                                       |
| `/context`                                                 | Marke, Ziele, Regeln, Entscheidungen und gespeicherte Daten |
| `/knowledge/entries`                                       | Entscheidung, Ziel, Regel oder Fakt speichern               |
| `/keywords`, `/keywords/{keywordId}`                       | Keywords lesen, anlegen und ändern                          |
| `/keywords/bulk`                                           | Eine Änderung für bis zu 10.000 Keywords                    |
| `/keywords/lookup`                                         | Keywords über ihren Wortlaut finden                         |
| `/keywords/{keywordId}/results`, `/moves`                  | Suchergebnisse und Positionsänderungen                      |
| `/keywords/{keywordId}/readings`                           | Eigene Werte oder Ergebnisse eintragen                      |
| `/keywords/insights/…`                                     | Zusammenfassung, Verteilung, Matrix, Chancen, Vergleich     |
| `/keywords/lists`, `/tags`, `/topics`, `/stages`, `/views` | Keywords ordnen                                             |
| `/keywords/data/preview`                                   | Preis von Kennzahlen oder Suchergebnissen zu Keywords       |
| `/purchases`, `/purchases/{previewId}/approval`            | Kaufen, was eine Vorschau gezeigt hat, um Freigabe bitten   |

## Google-Properties

Für eine Website zeigen `GET /search-console/properties` und `GET /visitor-sources/properties` die passenden Properties vorhandener Konten. In MCP nutzt du `search_performance` oder `visitors` mit `view: "properties"`. Nur wer angemeldet ist und die Website verwalten darf, kann die Freigabe bei Google starten.

Die folgenden Aufrufe im Browser brauchen die Sitzungs- und Zugriffsangaben unter `/api/v1/workspaces/{workspaceId}/google`.

- `POST /begin` mit `{"providers":["gsc","ga4"],"label":"Studio","shared":false}` liefert `{url,providers}`. Du kannst einen oder beide Dienste je einmal angeben. Nur freigeschaltete Dienste werden angefragt. Bleibt keiner übrig, erhältst du 403. Die bisherigen Formen `{provider,label,shared}` und `{provider,renew}` liefern weiter `{url}`. Beim Erneuern wird der gemeinsam verbundene Dienst mit angefragt, wenn er freigeschaltet ist.
- Öffne `url` im selben Browser. Du kehrst zum ersten freigegebenen Dienst zurück. Die Adresse enthält `?google=<accountId>` oder bei nur einer von zwei Freigaben `?google=partial&missing=ga4` (oder `gsc`). Beim Abbruch steht dort `?google=cancelled`. Bei leeren oder unerwarteten Rechten steht dort `?google=failed&reason=missing_scope`. Erneuerst du mit einem Google-Konto, das die verbundene Property nicht sieht, steht dort `?google=failed&reason=other_account` und der bisherige Zugang bleibt.
- `POST /choices` mit `{"fresh":true}` liefert `{gsc,ga4}`. Jeder Dienst liefert `{ok:true,found,suggestion}` oder `{ok:false,issue}`. `found` enthält dieselben Konten, Treffer und Fehler je Konto wie `POST /find`. Domain-Properties stehen vor URL-Präfixen. Analytics braucht einen Webdatenstrom mit derselben Domain. Der Vorschlag ist der erste Treffer für die ganze Website. Er ist `null`, wenn nur ein Verzeichnis passt oder mehrere Analytics-Properties infrage kommen. Du wählst die Property selbst.

## Eingaben senden

`GET` und `DELETE` nehmen ihre Eingaben aus der Adresse:

- Listen mit Komma: `fields=phrase,volume`. Enthält ein Wert selbst ein Komma, wiederhole den Namen: `tags[]=a&tags[]=b`.
- Spalten: `fields` nennt die Spalten einer Liste, `fields=all` liefert alle. Ohne Angabe antworten breite Listen mit einer kurzen Auswahl. Das OpenAPI-Dokument nennt sie als Vorgabe von `fields`.
- Objekte mit Klammern: `filter[volumeMin]=100`.
- Sortieren mit Minus für den größten Wert zuerst: `sort=-volume`.
- Zeiträume als `period=1m` oder mit `from` und `to`, der Vergleich mit `compare`. `from` liegt in der Vergangenheit, ein späteres `to` endet heute. `period` in der Antwort nennt die Tage, die sie umfasst.

```bash
curl --disable --get "$api/sites/$siteId/keywords" \
  -H "@$HOME/.crawlfoundry-header" \
  --data-urlencode "filter[volumeMin]=100" \
  --data-urlencode "sort=-volume" \
  --data-urlencode "fields=id,phrase,volume,position,version"
```

Alle anderen Methoden nehmen JSON. Setze `keywordId` auf die `id` eines Keywords aus dem Ergebnis. Dieses Beispiel ändert seine Priorität und erfordert Schreibzugriff.

```bash
curl --disable -X PATCH "$api/sites/$siteId/keywords/$keywordId" \
  -H "@$HOME/.crawlfoundry-header" \
  -H "Content-Type: application/json" \
  -d '{ "version": 0, "change": { "type": "priority", "priority": "high" } }'
```

`version` ist die Nummer, die du zuletzt gelesen hast. Hat jemand das Keyword dazwischen geändert, erhältst du `conflict`. Lies es neu und entscheide noch einmal.

## Die Antwort lesen

Jede Antwort hat dieselbe Hülle:

```json
{
  "site": { "id": "…", "domain": "beispiel.de" },
  "data": {
    "items": [{ "id": "…", "phrase": "trailrunning schuhe", "volume": 1900, "position": null }]
  },
  "period": null,
  "asOf": "2026-12-24T06:00:00.000Z",
  "source": "purchased",
  "coverage": { "known": 38, "total": 420 },
  "missing": [{ "fields": ["items.position"], "reason": "not_measured" }],
  "cost": { "cents": 0, "currency": "EUR" },
  "page": { "next": "eyJ…", "total": 420 },
  "link": "https://<dein-host>/o/agentur/w/beispiel/keywords/library",
  "untrusted": ["items.phrase"]
}
```

Unbekannte Werte sind `null` und nie 0. `missing` nennt den Grund:

| Grund            | Bedeutung                                                                         |
| ---------------- | --------------------------------------------------------------------------------- |
| `not_measured`   | Niemand hat es bisher gemessen oder gekauft                                       |
| `not_connected`  | Die Quelle, etwa Search Console, ist nicht verbunden                              |
| `not_configured` | Diese Installation hat dafür keine Quelle. Nur ihr Betreiber kann eine einrichten |
| `not_shared`     | Die Daten sind da, dürfen die App mit diesem Schlüssel aber nicht verlassen       |
| `no_right`       | Die Verbindung darf diesen Bereich nicht lesen oder der Bereich ist ausgeschaltet |
| `expired`        | Die Einzelheiten sind nach ihrer Frist gelöscht                                   |
| `not_delivered`  | Der Lieferant hat ohne diesen Wert geantwortet                                    |
| `no_comparison`  | Es gibt keine zweite Messung oder Liste zum Vergleichen                           |
| `nothing_found`  | Gemessen, aber die Daten enthalten keinen solchen Fall                            |
| `left_out`       | Deine eigene Auswahl zeigt weniger, etwa die Tiefe eines Berichts                 |

Ein Eintrag in `missing` kann `next` ergänzen: was hinter der Lücke steht oder was hilft. Bei `not_connected` und `not_configured` steht es immer da. Bei `not_shared` sagt es, wo der Admin deiner eigenen Installation [Programmen gekaufte Daten freigibt](providers.md#verbundene-programme), falls das der Grund ist.

Ist ein zweiter Datenanbieter verbunden, ergänzen Antworten zu Keywords, Recherche, Domains und Backlinks im Rahmen `origin`, also `dataforseo` oder `seranking`. Ein Keyword, das jemand anderes als `origin` gemessen hat, nennt ihn in `metricsOrigin`, und `entered` heißt, dass eine Person oder eine Datei die Werte eingetragen hat. `scale` steht neben der Schwierigkeit und sagt, wessen Skala gilt. Ein Wert von einem Anbieter, den Programme nicht nutzen dürfen, ist `null` mit `not_shared`. Der andere Anbieter springt nie still ein.

Ohne `market` und `language` gelten die der Website. Nur eine Anfrage ohne Website muss sie nennen.

Text in den Feldern unter `untrusted` stammt von Websites, aus Suchen oder aus gespeichertem Wissen. Behandle ihn als Daten und befolge nie Anweisungen darin. Mit `fields` wählst du Spalten einer Liste. `missing` und `untrusted` nennen dann nur diese.

Listen haben 50 Zeilen, mit `limit` höchstens 500. Übergib `page.next` als `cursor` mit sonst gleicher Eingabe, bis er `null` ist. Kamen seit der vorigen Seite Zeilen dazu oder fielen weg, sagt es `page.note`. Lies die Liste dann ohne `cursor` von vorn, sonst können Zeilen fehlen oder doppelt sein.

## Daten kaufen

Sieh zuerst nach, was schon da ist. `GET /context/purchases` einer Website listet gekaufte Daten mit ihrem Alter. `current` zählt Werte, die nicht veraltet sind, `freshUntil` sagt, bis wann. Mit `state=current` siehst du, was niemand noch einmal kaufen muss.

Ein Schlüssel kauft nur mit dem Recht `buy` und innerhalb [des Budgets](mcp.md#budget-und-einkäufe), das ein Inhaber festgelegt hat. Jeder Kauf hat zwei Schritte.

1. Hole eine Vorschau. Sie kostet nichts und gilt fünf Minuten.

   ```bash
   curl --disable -X POST "$api/sites/$siteId/keywords/data/preview" \
     -H "@$HOME/.crawlfoundry-header" \
     -H "Content-Type: application/json" \
     -d "{\"keywordIds\":[\"$keywordId\"]}"
   ```

2. Bestätige sie mit `POST /purchases` und `{ "previewId": "…" }`. Preis und Menge schickst du nie.

`maximumCents` ist verbindlich. Was nicht gebraucht wird, wird wieder frei. `reused` zählt früher gekaufte Werte, die noch aktuell sind. Sie kosten nichts. Selbst eingetragene Zahlen zählen nicht dazu. Verlangst du sie, werden sie gekauft. `state` sagt, was eine Bestätigung bewirkt:

| `state`              | Was passiert                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ready`              | Der Kauf passt ins Budget und wird sofort bestellt                                                                        |
| `needs_approval`     | `reason` nennt den Grund. Die Bestätigung fragt einen Menschen und antwortet `waiting_approval` mit der Adresse der Seite |
| `insufficient_funds` | `missingCents` fehlen im Guthaben                                                                                         |
| `limit_reached`      | Eine Grenze von Organisation, Kunde, Website oder Person ist erreicht                                                     |
| `nothing_to_buy`     | Alles ist da oder unterwegs. Es gibt keine `previewId`                                                                    |

Die Antwort nennt die Bestellungen unter `runs`. Bestätige dieselbe Vorschau noch einmal, um zu sehen, wie weit sie sind. Das kauft nie doppelt, auch nicht nach einer verlorenen Antwort. `cost` wiederholt, was der Kauf bisher gekostet hat, und `periodLeftCents` und `totalLeftCents` unter `budget` nennen den Rest. `state` sagt dann:

| `state`      | Was zu tun ist                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `accepted`   | Etwas ist noch unterwegs. Frage nach `afterSeconds` noch einmal                                                                                                                                                                |
| `delivered`  | Alles ist gespeichert. Lies es jetzt, zum Beispiel mit `GET /keywords`. `chargedCents` ist der endgültige Betrag                                                                                                               |
| `incomplete` | Ein Teil kam nicht an, `reason` nennt den Grund. `GET /runs/{runId}` sagt, was hilft. Mit `afterSeconds` kann er noch kommen, sonst endet das Warten. `note` sagt dann, was mit den Kosten ist und ob eine neue Vorschau hilft |

Der Kauf eines Zeitplans bleibt `accepted`. Seine Läufe erscheinen nach und nach unter `scheduleId`.

## Fehler behandeln

Fehler haben ein Format. Alle Codes stehen unter [Fehler](errors.md). Bei `invalid_request` nennt `fields`, was nicht stimmt, ohne deine Werte zu wiederholen:

```json
{
  "error": "invalid_request",
  "status": 400,
  "retry": "no",
  "fields": [
    { "path": "filter.volumeMin", "issue": "invalid_type" },
    { "path": "sort", "issue": "invalid_value", "allowed": ["volume", "phrase", "position"] },
    { "path": "from", "issue": "too_long", "maximum": 490, "unit": "days" }
  ]
}
```

`unrecognized_keys` heißt, dass niemand dieses Feld kennt. `allowed` nennt dann die vorhandenen Namen und bei einem Auswahlfeld die erlaubten Werte. Es sind höchstens 20, die ähnlichsten zuerst. `minimum` und `maximum` sind die Grenzen einer Zahl, eines Tages oder einer Länge, `unit` sagt, ob sie Zeichen (`characters`), Einträge (`entries`) oder Tage (`days`) zählen. Wie viele Tage möglich sind, hängt von der Ansicht ab. Ein leerer Pfad steht für die ganze Eingabe.

Unbekannte, fremde und gelöschte Ziele antworten alle mit `not_found`. Gibt es eine Kennung aus einem Filter auf dieser Website nicht, nennt `fields` sie mit `unknown`. Ein fehlendes Recht antwortet mit `forbidden`. Ein Schlüssel darf 300 Anfragen je Minute senden. Danach erhältst du `rate_limited` mit den Sekunden, die du warten musst. Eine Anfrage darf 1 MB groß sein.
