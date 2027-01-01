# Datenanbieter verbinden

Rankings, Marktdaten und KI-Antworten kommen von externen Anbietern. Der Betreiber der Installation verbindet sie einmal unter **Einstellungen** → **Betreiber** → **Anbieter**. Die Konten gelten dann für alle Organisationen und Websites. SEO-Daten kannst du stattdessen auch [aus deinem Guthaben bei Crawl Foundry](connect.md) kaufen. Mit eigenen Konten bezahlst du die Anbieter direkt. Crawl Foundry schlägt nichts auf, zeigt aber vor jeder Freigabe den Höchstbetrag.

## Konto hinzufügen

1. Öffne **Einstellungen** → **Betreiber** → **Anbieter** und wähle beim Anbieter **Einrichten**. Das Fenster führt dich auf kleinen Seiten mit höchstens drei Anweisungen und einem Bild der Stelle beim Anbieter.
2. Der Knopf auf der ersten Seite öffnet beim Anbieter genau die Seite, auf der du den Schlüssel anlegst oder deine Zugangsdaten findest. Füge ihn danach ein. Crawl Foundry prüft ihn sofort und kostenlos. Stimmt etwas nicht, steht der Grund am Feld.
3. Wähle, was zum Anbieter gehört: bei KI-Antworten die Modelle und dein Monatslimit, bei SEO-Daten die Limits, dazu bei DataForSEO die Bereiche. **Einschalten** macht das Konto benutzbar. Bis dahin kauft niemand etwas damit.

Du kannst jederzeit aufhören. Was geprüft ist, bleibt gespeichert, und das Fenster öffnet beim nächsten Mal beim ersten offenen Schritt. **Ansehen** zeigt später, was gilt und wann es geprüft wurde. Dort änderst du jeden Schritt für sich, prüfst noch einmal, schaltest aus oder entfernst den Zugang. Der bisherige Wert gilt, bis der neue geprüft ist.

Google, Bing, GitHub und der E-Mail-Versand haben die gleichen Fenster. Bei Google und Bing prüft Crawl Foundry sofort, ob Kennung und Geheimnis zusammenpassen. Danach meldest du dich einmal selbst an. Diese Probe belegt den Zugang, und erst dann steht dort, dass er für alle Websites gilt.

Für den [Website-Chat](chat.md#chat-einschalten) kannst du als Betreiber ein lokales Modell oder OpenRouter einrichten. Die Organisation wählt die Modelle und legt die Ausgabengrenzen fest. Der Chat ist ab Werk aus.

### Stand der Einrichtung

Die Übersicht zeigt gespeicherte Ergebnisse. Beim Öffnen fragt Crawl Foundry keinen Anbieter an und es entstehen keine Kosten. Gibt der Anbieter dein Guthaben nicht kostenlos an, entfällt der Schritt, sobald der Schlüssel funktioniert. Aus dem Limit eines Schlüssels lässt sich dein Guthaben nicht ablesen. Für SEO-Daten brauchst du ein Tages- und ein Monatslimit über null. Für KI-Antworten brauchst du ein Monatslimit über null und mindestens ein gewähltes Modell mit gültigem Preis. Für die Chrome-Ladezeiten reicht ein gültiger Schlüssel.

Limits und andere Angaben ohne neuen Schlüssel speicherst du jederzeit, auch wenn der Anbieter gerade nicht antwortet. Einen neuen Schlüssel übernimmt Crawl Foundry nicht, wenn der Anbieter ihn ablehnt, das Konto gesperrt oder der Anbieter nicht erreichbar ist. Dein bisheriger Zugang bleibt dann erhalten, auch beim Ersetzen per `--replace`. Der Grund steht unter dem Schlüsselfeld. Ist nur das Guthaben leer oder das Limit des Schlüssels erreicht, wird er gespeichert. Das Fenster zeigt dir, wo du das behebst. Klicke danach auf **Nochmal prüfen**. Erst dann nutzen Agenten das Konto. Nach dem ersten Import steht die kostenlose Prüfung noch aus. Bei GitHub entstehen App und Schlüssel mit einem Klick. Welche Projekte die App sieht, entscheidet danach jede Website. Angaben aus einer Datei kannst du hier nur ansehen. Eine Adresse für Meldungen brauchst du nicht.

### E-Mail-Versand prüfen

Als Betreiber kannst du die Adresse des Mailservers, die sichere Verbindung, die Anmeldung und den Absender in höchstens zehn Sekunden prüfen. Dabei geht keine Nachricht raus. Das Fenster prüft jeden Schritt, sobald du ihn ausgefüllt hast, und nennt das Feld, an dem es liegt. Beim Speichern prüft Crawl Foundry die Angaben erneut. Scheitert die Prüfung, bleiben deine bisherigen Einstellungen erhalten. Gib dein Passwort erneut ein, wenn du den Server, den Port, die Verschlüsselung oder den Benutzernamen änderst.

Pro laufendem Server sind zwölf Prüfungen pro Minute möglich. Speichern zählt mit. Eine Testnachricht geht nur an die Adresse, mit der du angemeldet bist. Du kannst bis zu drei Nachrichten pro Minute anfordern. Wartet noch eine auf den Versand, entsteht keine zweite. Sende nach einer Änderung eine neue Testnachricht, um den Versand zu bestätigen.

### Modelle für die KI-Sichtbarkeit

Beim Speichern eines Schlüssels und danach alle sieben Tage aktualisiert Crawl Foundry die Modellliste kostenlos. Als Betreiber kannst du sie einmal pro Minute neu abrufen. Scheitert der Abruf, siehst du die letzte gute Liste und den Grund. Nach einer Stunde versucht es Crawl Foundry erneut.

Ist OpenRouter nicht erreichbar, kannst du deinen gültigen Schlüssel für OpenAI, Anthropic oder Gemini trotzdem speichern. Vorhandene Preise oder feste Ersatzpreise gelten weiter. Fehlt beides, kannst du das Modell speichern und erst nach dem nächsten erfolgreichen Preisabruf Antworten bestellen.

OpenRouter veröffentlicht Namen und Preise ohne Schlüssel. Crawl Foundry prüft bis zu fünf Modelle je Hersteller, möglichst die beiden jüngsten Fassungen einer Reihe. Die Auswahl lässt Sondervarianten, auslaufende Modelle und Modelle nur für Bilder, Ton oder Programmierung weg. Bei der Suche mit Exa zählt nur deren Preis. Sonar nutzt seine eigene Suche. Für ein direktes Konto muss dein Schlüssel das Modell freigeben und der Preis des Herstellers eindeutig dazu passen. Perplexity nutzt Sonar über OpenRouter. Dafür ist kein eigener Listenabruf nötig. Die Empfehlung gilt dem neuesten passenden Modell der bewährten Reihe. Fehlt dein gespeichertes Modell bei zwei erfolgreichen Abrufen hintereinander, wird es als fehlend markiert. Gibt es einen Ersatz, siehst du einen Vorschlag. Deine Auswahl bleibt unverändert.

Auf der Seite **Modelle wählen** setzt du bei bis zu acht Modellen einen Haken. Das Modell unter **Standard** gilt für neue Prompts und den Prompt Explorer. Die Empfehlung ist schon gewählt und steht oben. Du suchst nach Modell oder Hersteller und sortierst nach Name oder Preis. Ist ein gewähltes Modell abgelöst, bietet die Seite den Nachfolger mit seinem Preis an. Unter **Einzelheiten** stehen der Dollarkurs und der Stand der Liste. Ein Klick darauf ruft sie neu ab.

Der typische Preis in Euro schätzt die Kosten einer Antwort mit einer Suche. Bei direktem Zugang rechnen wir mit 1.000 Einheiten für die Frage und 500 für die Antwort. Bei OpenRouter gilt die Schätzung für das jeweilige Modell. Zeigst du auf den Preis, siehst du auch, wie viel Crawl Foundry für eine Antwort höchstens von deinem Monatslimit reserviert. Du bekommst einen Hinweis, wenn schon eine Antwort das Limit überschreiten könnte. Verbindlich bleibt der Höchstpreis vor dem Kauf. Gebühren, die OpenRouter beim Aufladen von Guthaben berechnet, sind in beiden Beträgen nicht enthalten.

| Anbieter                                     | Wofür                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| DataForSEO                                   | Keyword-Daten, Suchergebnisse, Rankings, Domainanalyse, Backlinks, Google AI Overview und AI Mode |
| SE Ranking                                   | Zweite Quelle für Keyword-Kennzahlen, Keyword-Ideen, Domaindaten und Backlinks                    |
| Autovervollständigung                        | Keyword-Vorschläge                                                                                |
| OpenAI, Google Gemini, Anthropic, Perplexity | KI-Sichtbarkeit                                                                                   |
| OpenRouter                                   | KI-Sichtbarkeit und Agenten                                                                       |
| Chrome UX Report                             | Echte Ladezeiten bei Chrome-Nutzern, kostenlos                                                    |
| Bing Webmaster Tools                         | Suche, Index und Links bei Bing, kostenlos                                                        |

Änderungen gelten sofort, für geplante Prüfungen innerhalb von 15 Sekunden. Du kannst Vorschläge ohne Neustart aus- und einschalten. Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt. Die Seite zeigt höchstens die letzten vier Zeichen. Mitglieder, Inhaber von Organisationen und API-Schlüssel können Anbieter weder lesen noch ändern. Änderst du einen Login oder eine Gateway-Adresse, gib auch das Geheimnis erneut ein.

## Verbundene Programme

Programme, die über [MCP](mcp.md) oder die [REST-API](rest-api.md) verbunden sind, kaufen erst dann über dein eigenes Konto bei DataForSEO und lesen erst dann, was es gekauft hat, wenn du bestätigst, dass dein Vertrag das erlaubt. Beim Einrichten von DataForSEO fragt das Fenster danach. Setze den Haken **Verbundene Programme dürfen gekaufte Daten lesen und einkaufen** und geh weiter. Später änderst du es unter **Einstellungen** → **Betreiber** → **Anbieter** über **Ansehen** bei **Programme**, den Zugang trägst du dafür nicht neu ein. Fehlt der Haken noch, wenn du ein Programm verbindest, das kaufen darf, sagt die Seite das und öffnet dasselbe Fenster direkt dort.

- Nur der Admin der Installation kann ihn setzen oder entfernen, angemeldet in der App. Die Ereignisse unter **Einstellungen** → **Betreiber** → **System** nennen, wer es wann getan hat.
- Mit Haken lesen Programme auch, was dieses Konto früher gekauft hat. Die Rechte jeder Verbindung gelten weiter.
- Ohne Haken lesen Programme nichts davon und kaufen nichts, auch nicht aus einer Vorschau, die sie schon haben. Ihre Zeitpläne pausieren beim nächsten Lauf, und nur eine Person kann sie fortsetzen. Schon gesendete Aufträge werden wie gewohnt geliefert und abgerechnet.
- Er gehört zu diesem Konto. Ein neuer Login, das Entfernen des Anbieters oder das Wiederherstellen einer Sicherung entfernt ihn, ein neues Passwort nicht.
- Ist zusätzlich SE Ranking verbunden, hat es in seinem Fenster einen eigenen Haken. Ein Haken öffnet nie die Daten des anderen Anbieters. SE Ranking hat keinen Login, deshalb entfernt ein neuer Schlüssel den Haken, und was der frühere Schlüssel gekauft hat, bleibt in der App.
- Berichte, geteilte Links und Exporte von Personen bleiben, wie sie sind.

Solange die Installation SEO-Daten über [Connect](connect.md) kauft, gibt es diesen Haken nicht. Dann entscheidet die Vereinbarung von Crawl Foundry.

## Kostenlose Zugänge

Diese beiden Zugänge kosten nichts und haben deshalb kein Limit in Euro. Ohne sie sind die Funktionen aus, und die App sagt, was fehlt.

- **Chrome-Ladezeiten:** Aktiviere in der Google Cloud Console die **Chrome UX Report API** und lege unter **APIs & Services → Credentials** einen API-Schlüssel an. Beschränke ihn auf diese API. Google erlaubt 150 Anfragen je Minute und Projekt, Crawl Foundry bleibt bei höchstens 120. [Google beschreibt die Schritte](https://developer.chrome.com/docs/crux/api). Was die Werte bedeuten, steht unter [Echte Ladezeiten bei Chrome-Nutzern](site-audit.md#echte-ladezeiten-bei-chrome-nutzern).
- **Google Search Console und Analytics:** [Richte Google einmal für alle Websites ein](installation.md#google-search-console-und-google-analytics). Crawl Foundry prüft die Form der Kennung und die Rückgabeadresse. Vor dem Speichern prüft Google kostenlos, ob Kennung und neuer Schlüssel zusammenpassen. Lehnt Google das Paar ab, antwortet unklar oder ist nicht erreichbar, bleibt der bisherige Zugang erhalten. Die erste Anmeldung bestätigt die dauerhafte Freigabe. Die einzelnen Google-Dienste werden beim Abruf geprüft.
- **Bing Webmaster Tools:** Lege dort einen OAuth-Client an, kopiere Kennung und Geheimnis ins Fenster und melde dich einmal an. [So geht es](bing.md#für-betreiber).

[IndexNow](index-now.md) braucht keinen Zugang vom Betreiber. Der Nachweis ist eine Datei auf der jeweiligen Website.

## Zwei Anbieter für SEO-Daten

Neben DataForSEO kannst du SE Ranking verbinden. Mit nur einem der beiden gibt es nichts zu wählen, und der Hinweis am Wert nennt Anbieter und Datum.

1. Öffne **Einstellungen** → **Betreiber** → **Anbieter**, wähle bei SE Ranking **Einrichten** und füge den API-Schlüssel ein. Crawl Foundry prüft ihn kostenlos.
2. Setze deine Limits je Tag und Monat. Unter **Einzelheiten** steht der Preis für 1.000 Punkte aus deinem Vertrag. Wähle **Einschalten**.
3. Die Tabelle beider Anbieter zeigt jetzt je Datenart, wer zuerst liefert. Der zuerst verbundene führt, bis du wählst. Ein Klick ändert das. Er kostet nichts und gilt ab dem nächsten Abruf.

Wer zuerst liefert, wird zuerst gefragt. Bei Keyword-Kennzahlen wird der andere einmal nach dem gefragt, wozu der erste keinen Wert hat. Keyword-Ideen, Domaindaten und Backlinks kommen je Kauf von einem Anbieter. Du siehst einen Preis mit einem Höchstbetrag und bezahlst nur, was ankommt. Jeder Anbieter hat einen eigenen Beleg.

- Zeige auf einen Wert oder erreiche ihn mit der Tabulatortaste, um Anbieter und Datum zu sehen. Haben beide einen Wert, steht in der Tabelle die Spanne darunter. Werte werden nie gemittelt.
- Beide bewerten die Schwierigkeit auf ihrer eigenen Skala. Ein Wert des anderen Anbieters trägt den Zusatz **andere Skala**, steht beim Sortieren hinter den übrigen und zählt nicht zum Durchschnitt.
- Der Filter **Anbieter** zeigt nur die Werte von einem der beiden. Sortierung, Summen und Export folgen ihm.
- Die Seite eines Keywords, die Domain-Übersicht und die Backlinks vergleichen beide. Fehlt eine Seite, wähle **Zum Vergleich weitere Werte holen**. Die Vorschau nennt, was schon da ist und nichts kostet, den Höchstbetrag und den Rest deines Tageslimits. Danach wechselst du an derselben Stelle zwischen DataForSEO, SE Ranking und beiden.
- Domaindaten von SE Ranking gibt es für ganze Domains und Länder, nicht für einen Ordner, eine Seite, einen Ort oder Mobilgeräte. Eine Liste der verlinkten Seiten und gewonnene oder verlorene Domains liefert es nicht, dafür bleiben die Werte von DataForSEO stehen. Die Autorität ist eine eigene Skala und wird nie gemittelt.
- Bei Backlinks wählst du, wie viele Zeilen jede Liste haben darf. Der Höchstbetrag richtet sich danach.
- SE Ranking nennt beim Klickpreis keine Währung, deshalb bleibt das Feld leer.
- Verbundene Programme lesen Werte von SE Ranking und kaufen seine Keyword-Kennzahlen und Keyword-Ideen nur mit dem [Haken in seinem Fenster](#verbundene-programme). Domaindaten und Backlinks von SE Ranking werden nur in der App gekauft.

## Limits

DataForSEO hat ein Limit je Tag und je Monat, jeder KI-Anbieter eines je Monat. Die Limits gelten für alle Websites zusammen. **Ausschalten** setzt sie auf 0 und sperrt damit jeden kostenpflichtigen Abruf, der Zugang bleibt gespeichert. Vor jeder Anfrage reserviert Crawl Foundry den Höchstbetrag, damit gleichzeitige Käufe das Limit nicht gemeinsam überschreiten. Bei einer unklaren Antwort bleibt der Betrag reserviert, bis du ihn [mit der Rechnung abgleichst](invoice-check.md).

Ein über OpenRouter genutztes Modell zählt zum Limit von OpenRouter, auch wenn der Hersteller zusätzlich direkt verbunden ist. Ein neuer Login, Wechselkurs oder Bereich ändert die Preise. Hole danach ein neues Angebot ein und prüfe deine Zeitpläne.

## Websuche für KI-Antworten

KI-Antworten nutzen die Websuche, wenn das Modell sie unterstützt. Die unterstützten Modelle stehen unter [KI-Sichtbarkeit](visibility.md). Die Seite **Anbieter** hat dafür keinen Schalter, die API schon.

1. Lies `GET /api/v1/operator/providers` und behalte `kind`, `version` und die vollständigen `settings` des Anbieters.
2. Setze `settings.webSearch` auf `true` oder `false` und sende die drei Felder mit deiner Sitzung, `X-Crawl-Session` und `X-Crawl-Provider` an `POST /api/v1/operator/providers`. Ohne `secret` bleibt der Schlüssel erhalten.
3. Prüfe den neuen Preis. Frühere Freigaben gelten nicht mehr. Speicherst du einen neuen OpenRouter-Schlüssel, wird auch der Zugang für Agenten geprüft.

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

Neue reguläre Online-Installationen starten mit Google Web. Bei Updates, Wiederherstellungen, Offline-Installationen, Cloud und Connect schaltet sich Google Web nicht von selbst ein. Beim Start sendet die App keine Suchbegriffe.

Sobald du in der Keyword-Recherche mindestens drei Zeichen getippt hast und kurz innehältst, ruft die App Vorschläge ab. Dafür gibt es keine weitere Bestätigung. Startest du eine Recherche, fragt die App auch Varianten deiner Begriffe ab. Verbundene Programme können Vorschläge gezielt anfordern. Google erhält vom Server Suchbegriff, Land und Sprache. Crawl Foundry fügt weder deine Kennung noch die Domain deiner Website oder deine Organisation hinzu. Gib keine vertraulichen Angaben ins Suchfeld ein.

- **Direkt bei Google** braucht kein Konto. Die Quelle kann Anfragen ablehnen oder ihr Format ändern.
- **Über dein eigenes Gateway** liefert auch Vorschläge für Videos, Shopping, Nachrichten und Bilder. Das Gateway nimmt `query`, `locale`, `country` und `vertical` als JSON unter `/v1/suggest` mit einem Bearer-Token an.

Wähle die Quelle unter **Einstellungen** → **Betreiber** → **Anbieter** oder auf dem Installationsrechner. Für die Keyword-Recherche hat die in der App gespeicherte Quelle Vorrang. Entfernst du sie, gilt wieder die Wahl der Installation. Mit den folgenden Befehlen wählst du Google Web, prüfst den Dienst oder entfernst die Quelle der Installation.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
node dist/cf.mjs autocomplete --home DIR --disable
```

Schalte ein vorhandenes Gateway aus, bevor du Google Web wählst. Um alle Abrufe ohne Anbieterwechsel anzuhalten, schalte **Suchvorschläge** unter **Einstellungen** → **Betreiber** → **System** aus. Über die API sendest du dafür mit deinem Betreiberkonto `{"enabled":false}` an `POST /api/v1/operator/providers/suggestions`. Mit `{"enabled":true}` lässt du Abrufe wieder zu. Die Antwort und `GET` an derselben Adresse zeigen, ob Abrufe erlaubt sind (`enabled`) und eine Quelle eingerichtet ist (`configured`). Ein fehlender Dienst startet dadurch nicht.

Wenn du Google Web direkt nutzt, kann der Vorschlagsdienst auch ohne Marktdatenkonto die kostenlose Recherche ausführen. Öffne die gespeicherte Recherche und prüfe unter den Quellen, wie viele Vorschläge hinzugekommen sind. Ist dort ein früherer Abruf als nicht verfügbar markiert, starte eine neue Recherche. Bestehende Berichte bleiben unverändert.

Die Recherche nutzt Antworten sieben Tage lang erneut. Beim Tippen sind je Person und Minute 30 neue Abfragen möglich. Sperrt Google den Zugriff, pausieren neue Abrufe für alle eine Minute. Gespeicherte Antworten bleiben verfügbar. Es gibt keinen Wechsel zu einer kostenpflichtigen Quelle.

## Quellen mit einer privaten Datei wählen

Der in der App gespeicherte Google-Zugang gilt ohne Neustart. Bei einer eigenen Installation müssen externe Dienste erlaubt sein. Die Cloud kann Google separat nutzen, wenn die App über das Nginx-Profil oder eine verknüpfte Umami-Installation nach außen kommt. Der Zugang gilt nur für die gewählten Google-Dienste. Eine vorhandene Datei bleibt getrennt und gilt wieder, wenn du den gespeicherten Zugang entfernst. Prüfe vor dem Wechsel oder Entfernen die Zahl der betroffenen Konten und Website-Verbindungen. Jede Vorschau prüft bis zu 100 ältere Konten mit der neuen und der gespeicherten Kennung sowie der Kennung aus der Datei. Unlesbare und noch ungeprüfte Konten zählen als betroffen. Wiederhole die Vorschau bei vielen Konten. Wer ein Konto verbunden hat, kann es für alle verknüpften Websites auf einmal neu anmelden. Änderst du nur den Schlüssel, bleiben die Verbindungen erhalten. Nach jedem Speichern steht die Anmeldung zur Prüfung wieder aus.

Du kannst Google und weitere Quellen weiterhin in einer privaten JSON-Datei auf dem Installationsrechner einrichten. Bewahre sie außerhalb des Repositorys und des Webverzeichnisses auf und so, dass nur du sie lesen kannst.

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

Ein unter **Einstellungen** → **Betreiber** → **Anbieter** gespeichertes Konto hat Vorrang vor einer Datei. Übergib Schlüssel nie als Befehlsargumente.

### Bisherigen Umami-Verlauf behalten

Ergänze die vollständige private Datei um die Liste `linkedUmami`. Jeder Eintrag enthält die neue `workspaceId`, die genaue `domain`, die bisherige Website-ID `id` in Umami, die Serveradresse `address`, die Adresse des Trackers `scriptOrigin` und ein Sitzungstoken `token` mit Leserechten. Gib beide Adressen mit HTTPS und ohne Pfad an. Jede Website in Umami und jeder Arbeitsbereich dürfen nur einmal vorkommen. `external` kann ausgeschaltet bleiben. Mit Connect lässt sich diese Auswahl nicht kombinieren.

Prüfe die Zuordnung und führe `node dist/cf.mjs providers --home DIR --confirm < PRIVATE_FILE` aus. Wähle bei den Besuchern der Website Umami und **Vom Betreiber eingerichtet**. Vergleiche einen abgeschlossenen Zeitraum mit dem bisherigen Verlauf. Lass nur einen Tracker auf der Seite und prüfe, ob ein Besuch genau einmal ankommt. Die Verbindung liest die vorhandenen Daten. Skripte, Empfangspfade und Ereignisse bleiben an ihrem bisherigen Ort.
