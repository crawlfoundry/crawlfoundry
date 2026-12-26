# Datenanbieter verbinden

Rankings, Marktdaten und KI-Antworten kommen von externen Anbietern. Der Betreiber der Installation verbindet sie einmal unter **Admin-Bereich** → **Anbieter**. Die Konten gelten dann für alle Organisationen und Websites. SEO-Daten kannst du stattdessen auch [aus deinem Guthaben bei Crawl Foundry](connect.md) kaufen. Mit eigenen Konten bezahlst du die Anbieter direkt. Crawl Foundry schlägt nichts auf, zeigt aber vor jeder Freigabe den Höchstbetrag.

## Konto hinzufügen

1. Öffne **Admin-Bereich** → **Anbieter** und wähle beim Anbieter **Einrichten**.
2. Trage Schlüssel und Limits ein. DataForSEO braucht außerdem die Bereiche, die du nutzen willst.
3. Wähle **Verbindung testen**. Der Test ist kostenlos. Er bestätigt den Schlüssel, nicht jedes einzelne Modell.

| Anbieter                                     | Wofür                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| DataForSEO                                   | Keyword-Daten, Suchergebnisse, Rankings, Domainanalyse, Backlinks, Google AI Overview und AI Mode |
| Autovervollständigung                        | Keyword-Vorschläge                                                                                |
| OpenAI, Google Gemini, Anthropic, Perplexity | KI-Sichtbarkeit                                                                                   |
| OpenRouter                                   | KI-Sichtbarkeit und Agenten                                                                       |
| Chrome UX Report                             | Echte Ladezeiten bei Chrome-Nutzern, kostenlos                                                    |
| Bing Webmaster Tools                         | Suche, Index und Links bei Bing, kostenlos                                                        |

Änderungen gelten sofort, für geplante Prüfungen innerhalb von 15 Sekunden. Nur die Autovervollständigung braucht einen Neustart. Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt. Die Seite zeigt höchstens die letzten vier Zeichen. Mitglieder, Inhaber von Organisationen und API-Schlüssel können Anbieter weder lesen noch ändern. Änderst du einen Login oder eine Gateway-Adresse, gib auch das Geheimnis erneut ein.

## Verbundene Programme

Programme, die über [MCP](mcp.md) oder die [REST-API](rest-api.md) verbunden sind, kaufen erst dann über dein eigenes Konto bei DataForSEO und lesen erst dann, was es gekauft hat, wenn du bestätigst, dass dein Vertrag das erlaubt. Öffne DataForSEO unter **Admin-Bereich** → **Anbieter**, setze den Haken **Verbundene Programme dürfen gekaufte Daten lesen und einkaufen** und speichere. Das geht jederzeit, den Zugang trägst du dafür nicht neu ein. Fehlt der Haken noch, wenn du ein Programm verbindest, das kaufen darf, sagt die Seite das und öffnet dasselbe Fenster direkt dort.

- Nur der Admin der Installation kann ihn setzen oder entfernen, angemeldet in der App. Die Ereignisse im Admin-Bereich nennen, wer es wann getan hat.
- Mit Haken lesen Programme auch, was dieses Konto früher gekauft hat. Die Rechte jeder Verbindung gelten weiter.
- Ohne Haken lesen Programme nichts davon und kaufen nichts, auch nicht aus einer Vorschau, die sie schon haben. Ihre Zeitpläne pausieren beim nächsten Lauf, und nur eine Person kann sie fortsetzen. Schon gesendete Aufträge werden wie gewohnt geliefert und abgerechnet.
- Er gehört zu diesem Konto. Ein neuer Login, das Entfernen des Anbieters oder das Wiederherstellen einer Sicherung entfernt ihn, ein neues Passwort nicht.
- Berichte, geteilte Links und Exporte von Personen bleiben, wie sie sind.

Solange die Installation SEO-Daten über [Connect](connect.md) kauft, gibt es diesen Haken nicht. Dann entscheidet die Vereinbarung von Crawl Foundry.

## Kostenlose Zugänge

Diese beiden Zugänge kosten nichts und haben deshalb kein Limit in Euro. Ohne sie sind die Funktionen aus, und die App sagt, was fehlt.

- **Chrome-Ladezeiten:** Aktiviere in der Google Cloud Console die **Chrome UX Report API** und lege unter **APIs & Services → Credentials** einen API-Schlüssel an. Beschränke ihn auf diese API. Google erlaubt 150 Anfragen je Minute und Projekt, Crawl Foundry bleibt bei höchstens 120. [Google beschreibt die Schritte](https://developer.chrome.com/docs/crux/api). Was die Werte bedeuten, steht unter [Echte Ladezeiten bei Chrome-Nutzern](site-audit.md#echte-ladezeiten-bei-chrome-nutzern).
- **Bing Webmaster Tools:** Lege dort einen OAuth-Client an und trage Client-ID und Client-Schlüssel ein. [So geht es](bing.md#für-betreiber).

[IndexNow](index-now.md) braucht keinen Zugang vom Betreiber. Der Nachweis ist eine Datei auf der jeweiligen Website.

## Limits

DataForSEO hat ein Limit je Tag und je Monat, jeder KI-Anbieter eines je Monat. Die Limits gelten für alle Websites zusammen, 0 sperrt jeden kostenpflichtigen Abruf. Vor jeder Anfrage reserviert Crawl Foundry den Höchstbetrag, damit gleichzeitige Käufe das Limit nicht gemeinsam überschreiten. Bei einer unklaren Antwort bleibt der Betrag reserviert, bis du ihn [mit der Rechnung abgleichst](invoice-check.md).

Ein über OpenRouter genutztes Modell zählt zum Limit von OpenRouter, auch wenn der Hersteller zusätzlich direkt verbunden ist. Ein neuer Login, Wechselkurs oder Bereich ändert die Preise. Hole danach ein neues Angebot ein und prüfe deine Zeitpläne.

## Websuche für KI-Antworten

KI-Antworten nutzen die Websuche, wenn das Modell sie unterstützt. Die unterstützten Modelle stehen unter [KI-Sichtbarkeit](visibility.md). Die Seite **Anbieter** hat dafür keinen Schalter, die API schon.

1. Lies `GET /api/v1/operator/providers` und behalte `kind`, `version` und die vollständigen `settings` des Anbieters.
2. Setze `settings.webSearch` auf `true` oder `false` und sende die drei Felder mit deiner Sitzung, `X-Crawl-Session` und `X-Crawl-Provider` an `POST /api/v1/operator/providers`. Ohne `secret` bleibt der Schlüssel erhalten.
3. Prüfe den neuen Preis. Frühere Freigaben gelten nicht mehr. Wiederhole nach einer Änderung an OpenRouter den Verbindungstest für Agenten.

## Konten aus einer Datei übernehmen

Mit dem Quellcode kannst du mehrere Konten ohne Browser speichern. Der Befehl gibt nie einen Schlüssel aus.

```sh
corepack pnpm providers:import --daily-eur 10 --monthly-eur 50 --areas all < .env
```

Er erkennt `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` und `PERPLEXITY_API_KEY`.

| Option                         | Bedeutung                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `--daily-eur`, `--monthly-eur` | Pflicht. DataForSEO bekommt beide Limits, jeder KI-Anbieter das Monatslimit.                                                   |
| `--areas`                      | Pflicht für DataForSEO, `all` oder eine Liste aus `keywords,domains,links,ai-search`                                           |
| `--eur-per-usd`                | Wechselkurs, sonst 0,92                                                                                                        |
| `--replace`                    | Überschreibt bereits eingerichtete Konten                                                                                      |
| `--production`                 | Schreibt in eine Installation statt in die lokale Entwicklungsdatenbank. Braucht `CF_DB_HOST`, `CF_EPOCH` und `CF_SECRET_DIR`. |

## Keyword-Vorschläge

Vorschläge sind ab Werk ausgeschaltet. Ist eine Quelle verbunden, erscheinen sie beim Tippen in der Keyword-Recherche, und ein Recherchelauf fragt die Quelle nach weiteren Varianten. Der Server sendet Suchbegriff, Land und Sprache, nie eine Person oder Website. Der Browser verbindet sich nie mit der Quelle.

- **Direkt bei Google** braucht kein Konto. Die Quelle kann Anfragen ablehnen oder ihr Format ändern.
- **Über eigenes Gateway** liefert auch Vorschläge für Videos, Shopping, Nachrichten und Bilder. Das Gateway nimmt `query`, `locale`, `country` und `vertical` als JSON unter `/v1/suggest` mit einem Bearer-Token an.

Richte die Quelle unter **Admin-Bereich** → **Anbieter** oder auf dem Installationsrechner ein.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
node dist/cf.mjs autocomplete --home DIR --disable
```

`services.suggestions` muss `healthy` melden. Schalte ein vorhandenes Gateway aus, bevor du direkte Vorschläge wählst. Antworten werden sieben Tage wiederverwendet. Beim Tippen sind je Person und Minute 30 neue Abfragen möglich. Warte nach einem Fehler 20 Sekunden.

## Quellen mit einer privaten Datei wählen

Die Google-Anmeldung und einige Zusatzquellen legst du mit einer privaten JSON-Datei auf dem Installationsrechner fest. Bewahre sie außerhalb des Repositorys und des Webverzeichnisses auf und so, dass nur du sie lesen kannst.

```json
{
  "external": true,
  "google": { "clientId": "…", "clientSecret": "…", "testing": false },
  "autocomplete": { "direct": "google-web" }
}
```

```sh
node dist/cf.mjs providers --home DIR < PRIVATE_FILE
node dist/cf.mjs providers --home DIR --disable
```

Jeder Aufruf ersetzt die ganze Auswahl. Gib deshalb immer alle Quellen an, die du behalten willst. `--disable` entfernt alle. Ein Update behält die Auswahl. Eine wiederhergestellte Installation startet ohne sie.

| Feld             | Wirkung                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `external`       | Erlaubt Verbindungen zu Umami, Matomo, Plausible, Cloudflare und den Anbietern oben. Verbinde jede einzeln bei ihrer Website.                                                                          |
| `google`         | Search Console und Google Analytics 4, braucht `external`. `testing` beschreibt den Stand deines Google-Projekts. [So richtest du es ein](installation.md#google-search-console-und-google-analytics). |
| `autocomplete`   | `{"direct":"google-web"}` oder ein Gateway mit `address` und `token`                                                                                                                                   |
| `marketSupplier` | [Marktdatenkonto in einer Datei](market-supplier.md), braucht `external`                                                                                                                               |
| `marketLibrary`  | [Lizenzierte Marktdaten](market-library.md)                                                                                                                                                            |

Ein unter **Admin-Bereich** → **Anbieter** gespeichertes Konto hat Vorrang vor einer Datei. Übergib Schlüssel nie als Befehlsargumente.
