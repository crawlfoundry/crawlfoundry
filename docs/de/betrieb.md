# Lokale Installation betreiben

[English](../installation.md) · [Entwicklung und Beispielbetrieb](README.md)

## Karten für lokale Rankings

Neue Online-Installationen zeigen [OpenFreeMap](https://openfreemap.org/quick_start/) ohne Konto. Der Browser ruft beim Öffnen der Karte Kacheln für das sichtbare Gebiet ab. Dabei sieht der Dienst die IP-Adresse und das Gebiet. Suchbegriffe, Rankings und Ergebnis-URLs bleiben in der Anwendung. Offline-Installationen und wiederhergestellte Systeme starten ohne Hintergrundkarte. Messpunkte, zeitlicher Vergleich, Tabelle und CSV funktionieren auch dann. Der Wechsel des Kartendienstes löst keine neue Rankingmessung aus.

Mit `node cf.mjs maps --home DIR < map-profile.json` wählst du den Dienst für die ganze Installation. Eine laufende Webanwendung startet dabei neu. Lade offene Tabs anschließend neu. Die Datei enthält genau eines der folgenden Profile.

- `{"provider":"openfreemap"}` lädt öffentliche Kartenkacheln.
- `{"provider":"off"}` verhindert externe Kartenabrufe.
- `{"provider":"google","browserKey":"BROWSERSCHLÜSSEL","maximumUsd":"PREIS"}` nutzt die [Maps Static API](https://developers.google.com/maps/documentation/maps-static/usage-and-billing). Ersetze beide Platzhalter. Gib den geprüften Höchstpreis pro Kartenbild als positive USD-Dezimalzahl mit Punkt in Anführungszeichen an. Der Betrag dient der Vorschau. Die Anwendung prüft den Tarif nicht selbst. Setze das Abruflimit beim Anbieter und prüfe den Preis bei Tarifwechseln.

Bei Google sieht der Browser den Schlüssel. Verwende ausschließlich einen separaten, auf die Website und die Maps Static API beschränkten [Browserschlüssel](https://developers.google.com/maps/api-security-best-practices). Der Kartenabruf erfolgt erst nach Bestätigung für den angezeigten Ausschnitt. Google erhält dann Mittelpunkt, Zoomstufe, Bildgröße, IP-Adresse und Website-Ursprung. Die Installation trägt die Kosten. Bei einem Fehler gibt es keinen automatischen erneuten Abruf und keinen Anbieterwechsel. Dieser Adapter verwendet unsignierte Bild-URLs. Wenn dein Projekt [signierte Aufrufe](https://developers.google.com/maps/documentation/maps-static/digital-signature) verlangt, lasse Google deaktiviert. Hinterlege hier weder Server- noch Signaturschlüssel.

Bei eigenem Betrieb des App-Containers entsprechen die Felder `CF_MAP_PROVIDER`, `CF_MAP_BROWSER_KEY` und `CF_MAP_MAX_USD`. Die letzten beiden Werte werden nur für Google benötigt. Verwaltete Installationen erzeugen die Umgebung aus dem Profil.

## Optionales DataForSEO-Konto

Die [Anleitung zum SEO-Dateneinkauf](../market-supplier.md#deutsch) erklärt die private Einrichtung, Berechtigungen, USD-Tarife und den Belegabgleich. Das Aktivieren des Dienstes löst keinen Kauf aus. Richte das Konto nach einer Wiederherstellung separat ein.

## Start und Stopp

Der Quellstand ist für Linux auf amd64 mit Docker Compose, Node.js 24.15.0 und `tar` ausgelegt. Der lokale Build übergibt den vollständigen Inhalt an Docker, damit auch gleich große Dateien mit identischem Zeitstempel aktualisiert werden. Verwende einen privaten übergeordneten Ordner und ein neues Installationsverzeichnis. Der Controller prüft die festgelegten Basis-Images und baut Anwendung, Worker und isolierten Abrufdienst. Die Paketinstallation und fehlende Basis-Images benötigen Netzwerkzugriff. Sind die Images vorhanden, kannst du `--offline` ergänzen.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
node dist/cf.mjs install --home "$HOME/crawl/instance" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Öffne die exakt angegebene Adresse. Das Terminal zeigt einen privaten Einmalcode für 15 Minuten. Mit `code --home DIR` erzeugst du einen Ersatz. Zum Stoppen und Starten dienen `stop --home DIR` und `start --home DIR` am selben Controller. Standardmäßig laufen Caddy, Anwendung, PostgreSQL, Worker, Mail-Worker, Abrufdienst und Valkey. Nutzt du bereits Nginx mit HTTPS, wähle `--mode nginx`, gib die öffentliche HTTPS-Adresse an und binde die erzeugte `nginx-location.conf` in den passenden Server ein. Nur der lokale Anwendungsport wird veröffentlicht. Prüfe nach Proxy-Änderungen die Anmeldung, Live-Aktualisierung und Uploadgröße.

Prüfe unter Windows mit `deploy/start.ps1 -CheckOnly` die lokale Docker-Desktop-Umgebung für Linux amd64. `deploy/start.ps1` startet die lokale Installation und öffnet nach dem Bereitschaftstest den Browser. `deploy/stop.ps1` stoppt sie. Port 3100 muss frei sein. Die Hardwarevirtualisierung muss eingeschaltet sein.

## Optionale Docker-Dienste

Für lesende Prüfungen eines Repositorys gibt es ein gesondertes [Linux-Prüfprofil mit Firecracker](repository-read.md#profil-starten-und-zurücknehmen). Es erfordert einen eigenen Host und eine ausdrückliche Startfreigabe.

Der Grundbetrieb mit Caddy umfasst sieben Container, mit eigenem Nginx sechs. Die interne Besucheranalyse ergänzt einen Umami-Container mit einer eigenen Datenbank im vorhandenen PostgreSQL. Die Anbindung einer vorhandenen externen Instanz braucht keinen zusätzlichen Container. [Autocomplete](autocomplete.md) ergänzt einen separaten Worker. Beide Optionen sind zunächst aus. Sie lassen sich unabhängig schalten.

Wenn ein Zusatzdienst beim Start seine Prüfung nicht besteht, startet die App ohne dessen Anbindung. Prüfe `status`, behebe die Ursache und wiederhole `start`. Die Konfiguration bleibt erhalten. Bei veränderten Dienstdefinitionen stoppt der Controller zur Prüfung. Nach einer Wiederherstellung müssen die Dienste neu freigegeben werden.

## E-Mail-Versand

Der E-Mail-Versand bleibt ausgeschaltet, bis das Betreiberkonto unter **Einstellungen → Betreiber** einen SMTP-Server einrichtet. Nur das Betreiberkonto darf diese Einstellungen lesen, ändern, testen oder entfernen. Passwörter werden mit dem abgeleiteten Geheimnis `mail` verschlüsselt und nie an den Browser zurückgegeben.

Im Docker-Betrieb läuft der eigene Dienst `mail` mit `CF_TASK=mail` im internen Datenbanknetz sowie seinem eigenen ausgehenden Netz `mail-outbound` und erhält ausschließlich `worker` und das abgeleitete Geheimnis `mail`. In der lokalen Entwicklung (`corepack pnpm dev:local`) startet der Mail-Worker gemeinsam mit der Anwendung. Trage einen öffentlichen SMTP-Host, Port, `STARTTLS` oder `TLS`, optionale Zugangsdaten und die Absenderadresse ein, speichere und prüfe den Versand mit **Testmail senden** an die Betreiberadresse. Über **SMTP-Konfiguration entfernen** schaltest du den Versand wieder ab.

**Problem melden** in der oberen Leiste schickt einen Bug oder eine Hilfeanfrage per E-Mail an die Adresse in `CF_SUPPORT_ADDRESS` des Anwendungsdienstes, etwa `support@deine-domain.example`. Ohne sie geht die Meldung an die E-Mail-Adresse des Betreiberkontos der Installation. Die Installation sendet die Meldung selbst, sobald die SMTP-Einstellungen oben gespeichert sind. Bis dahin öffnet **Problem melden** die Meldung im E-Mail-Programm der Person, adressiert an dieselbe Adresse, mit Seite, Workspace und den letzten Fehlern. Ohne Betreiberkonto mit Adresse erklärt der Dialog, an wen man sich wenden kann. Die Meldung enthält Art, Beschreibung, Name und E-Mail der meldenden Person (auch als Antwortadresse), Organisation, Workspace, Pfad der aktuellen Seite, Zeitpunkt, Version der Installation und die letzten drei Fehler mit Code und Referenz, nie Sitzungen, Schlüssel, Cookies oder Eingaben. Jede Person kann zehn Meldungen pro Stunde senden. Für den Versand über Resend trägst du `smtp.resend.com` ein, Port 465 mit `TLS` oder 587 mit `STARTTLS`, den Benutzernamen `resend` und einen API-Schlüssel als Passwort sowie einen Absender auf einer in Resend bestätigten Domain.

## Google Search Console

Unter **Übersicht → Google-Suche** ein Konto mit Lesezugriff verbinden und die passende Property bestätigen. Eine exakt passende Domain-Property ist vorausgewählt. Unter **Datenquelle** lassen sich der Bericht aktualisieren, der Zugang wechseln und der tägliche Abruf einschalten. Ein Abruf umfasst einen Kalendermonat bis zum letzten verfügbaren Tag und einen gleich langen Vorzeitraum. In der Kopfzeile stehen 7 Tage sowie 1, 2, 3, 6, 12 oder 16 Monate zur Wahl. Fordere fehlende Tabellen für den gewählten Zeitraum ausdrücklich an. Der Wechsel des Zeitraums und das Öffnen gespeicherter Ergebnisse lösen keine externe Anfrage aus. Für lange Zeiträume zeigt der Bericht den ersten verfügbaren Tag. Nach einem Kontowechsel stehen Detailabrufe erst nach der ersten erfolgreichen Aktualisierung zur Verfügung. Einzelne Tage und Suchanfragen können fehlen. Pro Zeitraum werden bis zu 5.000 Suchanfragen, 5.000 Seiten und 2.500 Kombinationen abgerufen. Der Bericht weist auf fehlende Bereiche und erreichte Grenzen hin. Sitemaps lassen sich schon vor den ersten Suchdaten separat abrufen. Dieser Abruf aktualisiert nur die aktuelle Ansicht. URL-Prüfungen werden auf Wunsch gespeichert.

Für den lokalen Entwicklungsserver vorzugsweise einen Webclient mit `http://127.0.0.1:3101/api/v1/google/callback` registrieren und `clientId`, `clientSecret` und `testing` in der privaten `google.json` im Entwicklerverzeichnis hinterlegen. Bei einer bestehenden HTTPS-Rücksprungadresse auf localhost kann alternativ eine `google-local.json` die Dateipfade `env`, `cert`, `key` und den Wahrheitswert `testing` enthalten. Die Umgebungsdatei liefert `GOOGLE_SEARCH_CONSOLE_CLIENT_ID`, `GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET` und `GOOGLE_SEARCH_CONSOLE_REDIRECT_URI`. Ein vertrauenswürdiges Zertifikat für localhost und ein freier Port über 1023 sind erforderlich. Der Entwicklerprozess öffnet den Port nur lokal während der Anmeldung und schließt ihn nach der letzten Antwort oder zehn Minuten ohne neuen Anmeldeversuch. Dateien privat außerhalb des Projekts aufbewahren. Änderungen werden beim Neustart übernommen. Die Standarddatei hat Vorrang.

## Optionale Besucheranalyse in Docker

Lass die Installation nach der Einrichtung des Inhaberkontos laufen. Der Controller der installierten Version startet Umami 3.5.1 im internen Datenbanknetz. Er richtet eine eigene Datenbank und einen eingeschränkten Zugang ein und startet die Anwendung neu. Halte den Umami-Port privat. Für Besucher muss nur die HTTPS-Adresse der Installation erreichbar sein.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Fehlt das Image, lädt der Controller es standardmäßig herunter. Für den Offline-Betrieb importierst du zuerst das geprüfte Linux-amd64-Image mit `docker load -i "$UMAMI_ARCHIVE"` und ergänzt beim Befehl `tracking` die Option `--offline`. Der Controller prüft das Image anhand der [festgelegten Kennungen](../../deploy/templates/images.json).

Prüfe, ob `tracking.state` auf `enabled`, `tracking.authenticated` auf `true` und `services.umami` auf `healthy` steht. Bei fehlender oder ungeprüfter Sicherung liefert der Status weiterhin Code 2. Wähle in der Besucheransicht deiner Website **Crawl Foundry Tracking**. Binde das erzeugte Skript mit Einwilligungssteuerung ein und prüfe einen Seitenaufruf nach Zustimmung.

Mit `node dist/cf.mjs tracking --home "$HOME/crawl/instance" --disable` stoppst du die Erfassung. Verschlüsselte Sicherungen enthalten weiterhin beide Datenbanken. Updates erhalten das Profil. Nach einer Wiederherstellung bleibt die Erfassung aus. Aktiviere sie nach dem Abgleich und `resume` erneut, verbinde jede Website und ersetze das jeweilige Skript. Die Anleitungen für die [interne Besucheranalyse](../../deploy/templates/tracking.md#interne-besucheranalyse) und [externe Dienste](../../deploy/templates/providers.md#optionale-externe-dienste) beschreiben die getrennten Einstellungen.

## Besucher und Website-Bestätigung

Unter **Übersicht → Besucher** stehen die vier Kennzahlen und der Tagesverlauf aus dem gespeicherten Bericht. Wähle eine Kennzahl oder die Anzahl der Besuche, um das Diagramm zu wechseln. Die Zeitraumwahl ändert nur den Verlauf. Für die Tabellen gilt weiterhin der Berichtszeitraum. Eigene Umami-Server liefern bis zu 500 Einträge pro Kategorie. Der sichtbare Reiter ruft alle 30 Sekunden Live-Daten ab, wenn du aktualisieren darfst. Nach fünf Minuten ohne Aktivität pausiert der Abruf. Im gespeicherten Stand beginnt der Tag um Mitternacht UTC, im Live-Bericht um Mitternacht Ortszeit.

**Datenquelle → Skript prüfen** oder **Site Audit** prüft die öffentliche HTTPS-Startseite. Skriptadresse, Website-ID, Host und Prüfmerkmal müssen zum Prüfzeitpunkt übereinstimmen. Bei bereits verbundenen Websites ergänzt du das separate Audit-Attribut am vorhandenen Skript. Behalte das ursprüngliche Attribut und nutze nur ein Messskript. Google erfordert Inhaberrechte für eine passende Domain oder die HTTPS-Stammadresse in der Search Console. Beide Prüfungen lassen Zugriffsrechte und Indexierung unverändert.

Für eine dauerhafte lokale Entwicklungsinstallation kann der Betreiber eine bestehende Umami-Sitzung über die Standardeingabe an `node tools/developer-link.ts` übergeben. Das JSON-Objekt enthält `workspaceId`, `domain`, `id` (Umami-Website-ID), `address` (HTTPS-Ursprung ohne /api), `scriptOrigin` und `token`. Nutze ein eingeschränktes Konto und einen privaten Eingabekanal. Starte den lokalen Server neu und wähle unter Besucher die bestehende Messung aus. Die verschlüsselte Zuordnung gilt nur für diese Installation. Jeder Workspace hat höchstens eine Zuordnung. Die erste bleibt in `umami.enc`, weitere liegen je in einer eigenen Datei unter `umami/`. Für eine weitere Website derselben Instanz genügen `workspaceId`, `domain` und `id` mit der Option `--like <Workspace-ID>`. Dann übernimmt das Werkzeug den Zugang einer bestehenden Zuordnung. Eine Zuordnung gilt nur für ihren eigenen Workspace und ihre Domain. Das Werkzeug überschreibt keine vorhandene Zuordnung. Abgelaufene Sitzungen muss der Betreiber erneuern.

## Eigene Website über HTTPS prüfen

Die [Anleitung zur öffentlichen HTTPS-Freigabe](https-freigabe.md) erklärt den Nachweis per Datei oder Search Console, die Betreiberfreigabe, Laufzeit und den Widerruf. Lass den [isolierten Abrufdienst](https-netz.md) bis zur Netzprüfung vom Netz getrennt. Das [synthetische HTTPS-Labor](https-labor.md) bleibt eine separate Option. Für Inhalte aus JavaScript kannst du [den lokalen Chromium-Dienst einrichten](renderer.md).

## Statische Dateien über isoliertes HTTP prüfen

Der Dateiimport in der Anwendung liest Dateien direkt. Für einen eigenen HTTP-Test kann der Betreiber einen öffentlichen HTML-Export in einem isolierten Vorschaunetz bereitstellen. Verwende einen reservierten Namen unter .test oder .example. Trage die tatsächliche Adresse des Inhabers und die Organisations-ID aus den Einstellungen ein. Für `site` und `erase` muss der Betreiber zugleich aktiver Inhaber dieser Organisation mit vollem Zugriff sein. Der Auftragspreis muss null sein. Ein Inhaberwechsel lässt das Betreiberkonto unverändert.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --origin http://preview.test --directory "$HOME/public-html" --email "$OWNER_EMAIL" --organization "$ORG_ID"
```

Der Abrufdienst prüft die freigegebene Adresse, Pfade, Namensauflösung, Weiterleitungen und Robots-Regeln. Er nutzt kein öffentliches DNS. Ersetze den Seiteninhalt und prüfe im selben Workspace erneut. Daraus lässt sich weder die öffentliche Erreichbarkeit noch das Ergebnis von JavaScript-Rendering ableiten.

## Belege lesen

Die lokalen Befehle `reader` und `grant` setzen voraus, dass der Betreiber aktiver Inhaber der betreffenden Organisation mit vollem Zugriff ist. Gehört die Organisation einer anderen Person, kann diese nach der Anmeldung selbst Clients in der Weboberfläche freigeben.

Öffne unter Einstellungen den Bereich Zugriff. Wähle MCP oder REST und bestätige Website und Client. Speichere den einmalig sichtbaren Schlüssel im geschützten Speicher des Clients. Sende `Authorization: Bearer <Schlüssel>` und `X-Crawl-Client: <Client>` an die angezeigte Adresse. Bei MCP muss auch der Clientname beim Verbindungsaufbau übereinstimmen. Schlüssel beginnen mit `cfk_` und gelten bis zum Widerruf. Wahlweise endet ein Schlüssel nach 30 Tagen, 90 Tagen oder einem Jahr. Die Zugriffsliste zeigt Rechte und letzte Nutzung jedes Schlüssels. Der Widerruf in der Zugriffsliste sperrt weitere Abrufe. Verliert eine Person die Inhaberrolle oder die Mitgliedschaft, werden alle ihre Schlüssel widerrufen. Je Person und Website sind bis zu 20 aktive Schlüssel möglich. Jeder Schlüssel darf bis zu 300 Anfragen pro Minute senden. Kopien beim Client bleiben dort erhalten.

Beginne bei REST mit `GET /api/v1/workspaces/{workspaceId}/context`. Unter dem Workspace erreichst du `/audits/{auditId}/details`, `/audits/{auditId}/urls`, `/audits/{auditId}/findings` und `/work-packages/{packageId}`. Bei HTTP 410 sind die Laufdetails abgelaufen. Ein gespeichertes Paket kann weiterhin Vorher-Beleg und Vergleich enthalten. Der Wert null beim HTTP-Status bedeutet, dass es für die Datei keine HTTP-Messung gab. Bei Streamable HTTP nutze `/mcp`, lies die angebotenen Werkzeuge aus und gib dieselbe Workspace-ID an. Schlüssel gehören in keine URL.

Nur ein neu bestätigter Schlüssel kann zusätzlich [importierte Rankings und Backlinks lesen](marktbelege.md). Die Freigabe umfasst auch Importe für andere Domains im gewählten Workspace.

Du kannst [Tageswerte aus Suche und Besucherstatistik sowie die Anzahl der Antworten mit Website-Zitat und der Inhaltsprüfungen](messwerte-lesen.md) einzeln freigeben. Alle vier Rechte sind zunächst ausgeschaltet und gelten nur für gespeicherte Daten.

## Dienste prüfen

Nur das Betreiberkonto kann die Seite **Betreiber** öffnen. Solange die Seite sichtbar ist, fragt sie den Status alle 15 Sekunden ab. Für „Bereit“ braucht ein Dienst eine positive Meldung innerhalb der letzten 45 Sekunden. Live-Aktualisierung, Auftragsverarbeitung, Abrufdienst und isolierter HTTP-Abruf haben jeweils einen eigenen Status. Schlägt die Abfrage fehl, verschwindet der alte Stand bis zum nächsten erfolgreichen Abruf.

Für Sicherungen gelten dieselben Regeln wie im Terminal. Ein Fehler nach der letzten erfolgreichen Prüfung hat Vorrang. Ersetze eine mehr als 24 Stunden alte Sicherung auch dann, wenn du sie gerade geprüft hast. Der Prüfzeitpunkt kann sich auf ein früheres Archiv beziehen. Nach einer Wiederherstellung siehst du den übernommenen Sicherungsstand und den Zeitpunkt der Freigabe getrennt. Erstelle und prüfe eine neue Sicherung. Ein lokaler Prüfpunkt der Entwicklungsumgebung ersetzt keine Sicherung auf einem separaten System.

## Signiertes Update vorab prüfen

Über den [signierten Update-Kanal](../update-policy.md) kannst du GitHub Releases, einen HTTPS-Spiegel oder ein lokales Verzeichnis prüfen und anschließend ein geprüftes Angebot installieren. Die Installation bleibt standardmäßig manuell. Benachrichtigungen, automatische Korrekturen und automatische kompatible Funktionsupdates wählst du jeweils ausdrücklich.

Verwende den **bisherigen vertrauenswürdigen Controller**. Entpacke das Zielpaket in ein eigenes privates Verzeichnis. Setze `CF_RELEASE_PUBLIC_KEY` auf den unabhängig beschafften Schlüssel, `CF_RELEASE_EVIDENCE` auf die [Nachweise der Zielversion](mitwirken.md) und `NEW_DIST` auf deren Verzeichnis `dist`.

```sh
node dist/cf.mjs check-update --home "$HOME/crawl/instance" --package "$NEW_DIST"
```

Der Controller prüft lokale Dateien und fragt beim installierten Dienst den Datenbank- und Sicherungsstand ab. Er führt das Zielpaket nicht aus, lädt keine Images, erstellt keine Sicherung und startet kein Update. `compatible` umfasst den signierten Versionswechsel, PostgreSQL-Image, Basisdienste, Speicherplatz der Installation, Schema und offene Vorgänge. Bei `unknown` (unbekannt) oder `blocked` (gesperrt) endet die Prüfung mit Code 2. Folge dem Hinweis unter `next` und prüfe erneut. Das manuelle Update prüft zusätzlich optionale Dienste, Images und Archivspeicher und verifiziert eine neue verschlüsselte Sicherung. Die lokale Vorschau erkennt keine zurückgezogenen Versionen.

### Ein Paket für den Update-Test vorbereiten

Wer ein Release erstellt, kann vor dem Bauen `deploy/templates/release-notes.json` anlegen. Die Datei enthält die passende `version`, das Veröffentlichungsdatum `published` (JJJJ-MM-TT) und die Objekte `en` und `de` mit je einer Textliste für neue Funktionen (`features`) und notwendige Schritte (`steps`). Fehlt die Datei, zeigt der Bericht `notes: null`.

Setze für `corepack pnpm package` die Variable `CF_PREDECESSOR_DIST` auf das entpackte `dist` der früheren signierten Version, `CF_PREDECESSOR_EVIDENCE` auf deren Nachweisverzeichnis und `CF_RELEASE_PUBLIC_KEY` auf den unabhängig beschafften öffentlichen Schlüssel. Bewahre alle drei außerhalb des Ausgabeverzeichnisses auf. Damit wählst du einen früheren Webclient für den Kompatibilitätstest aus. Der Paketbau prüft das signierte Paket und verlangt die unveränderte Reihenfolge und den Inhalt aller bisherigen Migrationen. Neue Migrationen dürfen folgen. Ohne beide Vorgängervariablen verwenden lokale Installationstests den künstlichen Vorgänger `0.0.0`, den die Vorschau ablehnt.

Prüfe vor dem Signieren den tatsächlichen Versionswechsel hinter beiden Proxys. Behalte für `corepack pnpm test:release` dieselben Eingaben bei und setze `CF_RELEASE_EVIDENCE` auf die signierten Nachweise der **neuen** Version für genau diesen Vorgänger. Der Paketbau allein belegt keine Kompatibilität.

## Sichern, aktualisieren und wiederherstellen

Schütze die Installation und den getrennten Schlüssel im benachbarten Ordner `recovery`. Verwende für Archive ein eigenes privates Verzeichnis. Ein Snapshot erzeugt ein verschlüsseltes Archiv und prüft es mit einer temporären Wiederherstellung. Setze `ARCHIVE` auf die gespeicherte Datei. Für ein Update mit dem neuen Controller setze `NEW_ARCHIVE` auf einen unbenutzten Pfad außerhalb der Installation. Bewahre das bisherige Paket mit seinem Controller auf.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

Bei Handlungsbedarf endet die Statusprüfung mit Code 2. Vergleiche den letzten Sicherungs- und Prüfzeitpunkt. Verwahre eine zusätzliche Kopie des Schlüssels getrennt vom Archiv. Beispiele für systemd liegen unter `deploy/templates`.

Stoppe die ursprüngliche Installation und verwende ein neues Zielverzeichnis. Alte Sitzungen, Schlüssel und Mitgliedschaften bleiben gesperrt. Mit `candidates` siehst du die Konto-ID, den Betreiberstatus und die Inhaberrollen zum Zeitpunkt der Sicherung. Gleiche spätere Rollenwechsel, Löschungen, Widerrufe und offene Vorgänge ab, bevor du `--reconciled` bestätigst. Ergänze für jedes später gelöschte Paket `--receipt HASH`. Übergib ein neues Passwort aus einer privaten Datei.

Bei einer Einzelinstallation ist der Betreiber in der Regel auch Inhaber der ausgewählten Organisation. Der Controller prüft beide Rollen an der gestoppten Quelle, bevor er sie stilllegt.

```sh
node dist/cf.mjs restore --home "$HOME/crawl/recovered" --archive "$ARCHIVE" --key "$RECOVERY_KEY" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs candidates --home "$HOME/crawl/recovered" --email "$OPERATOR_EMAIL"
node dist/cf.mjs resume --home "$HOME/crawl/recovered" --from "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

Die Wiederherstellung setzt die Anmeldeepoche und das Passwort neu. Erstelle und prüfe anschließend sofort eine neue Sicherung. Erteile nur noch benötigte Zugänge erneut.

### Unterschiedliche Inhaber oder mehrere Organisationen

Vor der Stilllegung prüft `--from` für jede gesicherte Organisation, ob das lokale Konto des aktuellen Inhabers im Archiv vorhanden ist. Hat sich ein Inhaber erst später registriert, starte die ursprüngliche Installation und erstelle eine neue Sicherung. Auch bei einer ausdrücklich abgelehnten Stilllegung wegen geänderter Rollen lässt sich die Quelle neu starten. Wurde die Übergabe unterbrochen, wiederhole `resume` mit derselben Quelle und demselben Ziel. Lasse die Sperrdatei bestehen.

Gehört die Organisation einer anderen Person, lasse bei `resume` die Angabe `--organization` weg. Dadurch wird nur das Betreiberkonto freigegeben. Bestätige jede weitere Organisation einzeln mit der E-Mail-Adresse des aktuellen Inhabers. Mit `reset` lässt sich nur das Passwort eines bereits zur Anmeldung freigegebenen Kontos ändern. Bewahre die private Datei `recovery-roles.json` und ihren Prüfschlüssel `secrets/recovery-roles` in der wiederhergestellten Installation auf. Die CLI prüft beide Dateien vor jeder weiteren Freigabe.

```sh
node dist/cf.mjs recover-organization --home "$HOME/crawl/recovered" --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

Verwende `--new-password` und die private Eingabedatei nur bei der ersten Freigabe eines Kontos mit noch gesperrtem Passwort. Lasse beides bei einem bereits freigegebenen Konto weg. Das Passwort bleibt dann erhalten und die Person meldet sich neu an. Fehlende Konten, unklare Besitzverhältnisse und Organisationen mit aktiven Mitgliedern lassen sich auf diesem Weg nicht zuordnen.

Ist die Quelle verloren, bestätige jede Rolle anhand aktueller, vom Archiv unabhängiger Unterlagen. Ersetze `--from DIR` durch `--source-lost --verified-operator ACCOUNT_ID`. Ergänze für jede bei `resume` oder `recover-organization` gewählte Organisation `--verified-owner ORGANIZATION_ID:ACCOUNT_ID`. Gleiche die IDs mit dem archivierten Konto ab. Weder der alte Rollenstand noch ein Löschbeleg genügt als aktueller Nachweis. Lasse Konten und Organisationen ohne Bestätigung gesperrt.
