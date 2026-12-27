# Crawl Foundry installieren und betreiben

Diese Seite richtet sich an die Person, die den Server betreibt. Sie behandelt Installation, Zusatzdienste, Sicherungen und Updates. Die ersten Schritte in der App stehen unter [Erste Schritte](getting-started.md).

## Mit einem Befehl installieren

Du brauchst Node.js 24.15 oder eine neuere 24er-Version und Docker mit Linux-Containern auf x64. Das ist Docker Desktop oder Docker Engine mit dem Compose-Plugin und einem Konto, das Docker verwenden darf. Der erste Start lädt Pakete und Basis-Images und baut die Dienste. Das dauert einige Minuten.

```sh
git clone https://github.com/crawlfoundry/crawlfoundry.git
cd crawlfoundry
node deploy/start.mjs
```

Der Befehl prüft Docker, baut das Paket, richtet die Dienste ein und öffnet `http://127.0.0.1:3100`. Gib dort innerhalb von 15 Minuten den Einmalcode aus dem Terminal, deine E-Mail-Adresse und ein Passwort ein. Damit bist du Betreiber, und die nächste Seite legt deine erste Website an. Halte den Code geheim. Einen neuen erzeugt `node dist/cf.mjs code`.

- Port 3100 ist belegt: `node deploy/start.mjs --port 3200`. Nach der Installation steht der Port fest.
- Anderes Datenverzeichnis: Ergänze `--home DIR` hier und bei allen späteren Befehlen. Vorgabe ist `.local/crawlfoundry` im Quellordner. Der Wiederherstellungsschlüssel liegt daneben in `.local/recovery`.
- `node deploy/start.mjs --check` prüft nur Node.js und Docker. Mit `--no-browser` bleibt der Browser zu. Für `--offline` müssen alle Basis-Images vorhanden sein.

Unter Windows führt `deploy/start.ps1` dieselben Schritte aus. Ist Docker Desktop installiert und geschlossen, öffnen beide Varianten es.

Danach kannst du [Crawls öffentlicher Websites einschalten](#öffentliche-websites-crawlen) und [eine Sicherung anlegen](#sichern-und-aktualisieren).

## Fertige Images installieren

Dieser Weg braucht nur Docker, auf x64 oder ARM. Er steht ab der ersten veröffentlichten Version bereit. Ersetze `VERSION` durch diese Version.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry:VERSION install
```

Der Installer lädt die Images, startet die Dienste und zeigt Adresse und Einmalcode. Daten, Einstellungen und Schlüssel liegen im Docker-Volume `crawlfoundry`. Mit dem Docker-Socket erhält der Installer volle Kontrolle über Docker. Prüfe deshalb vorher die Signatur, die bei der Version angegeben ist.

- Weitere Befehle nutzen denselben Aufruf, zum Beispiel `status`, `stop`, `start` oder `code`.
- SEO-Daten aus deinem Guthaben bei Crawl Foundry kaufen: Ergänze `--connect CODE` bei `install`. Woher der Code kommt, steht unter [Connect](connect.md#beim-installieren-verbinden).
- Andere Adresse: Ergänze `--origin http://127.0.0.1:3200` bei `install`. Eine zweite Installation braucht bei jedem Befehl einen eigenen `--name NAME`.
- Kopiere den Wiederherstellungsschlüssel aus dem Volume, bevor du Daten speicherst. Binde dafür vor dem Image-Namen mit `-v "$HOME/crawl-backups:/backups"` einen privaten Ordner ein und führe `recovery-key --directory /backups` aus. Sicherungen legst du genauso mit `backup --archive /backups/DATUM.cfb` an. Einen Pfad ohne eingebundenen Ordner lehnt der Installer ab, weil sein Container nach jedem Befehl gelöscht wird.
- Umami, JavaScript-Rendering und der Bau aus dem Quellcode brauchen derzeit x64.

## Starten, stoppen und prüfen

```sh
node dist/cf.mjs stop
node dist/cf.mjs start
node dist/cf.mjs status
```

Standardmäßig laufen Caddy, Anwendung, PostgreSQL, Worker, Mail-Worker, Abrufdienst, der Dienst für den Datenkauf und Valkey. Nur der lokale Anwendungsport wird veröffentlicht. Nach einem Neustart von Docker oder des Rechners laufen sie wieder an, sofern du sie nicht gestoppt hast. `status` liefert bei Handlungsbedarf Code 2. Das gilt auch für eine neue Installation ohne geprüfte Sicherung.

In der App zeigt **Einstellungen → Betreiber → System** denselben Zustand. Öffnen kann ihn nur das Betreiberkonto. Ein Dienst gilt als bereit, wenn er sich in den letzten 45 Sekunden gemeldet hat.

### Wenn eine Verbindung scheitert

| Meldung oder Beobachtung                                                              | Was hilft                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker wurde nicht gefunden                                                           | Installiere Docker Desktop oder Docker Engine mit dem Compose-Plugin und öffne ein neues Terminal.                                                                                                                                 |
| Docker antwortet nicht                                                                | Öffne Docker Desktop. Unter Linux startest du den Dienst `docker` und prüfst, ob dein Konto ihn verwenden darf.                                                                                                                    |
| Port 3100 ist belegt                                                                  | Beende das andere Programm oder installiere mit einem anderen Port.                                                                                                                                                                |
| Docker hat keine freien Netzbereiche                                                  | Entferne ungenutzte Docker-Netze oder gib Docker einen weiteren Adressbereich.                                                                                                                                                     |
| Ein Image lässt sich nicht laden                                                      | Prüfe die Internetverbindung und den Proxy von Docker und wiederhole denselben Befehl. Er macht dort weiter, wo er aufgehört hat.                                                                                                  |
| Die Seite öffnet sich nach der Installation nicht                                     | Starte `node dist/cf.mjs status`, behebe den Fehler beim genannten Dienst und wiederhole `start`.                                                                                                                                  |
| Ein Crawl meldet, dass die Website nicht erreichbar ist                               | Öffne die Website vom Server aus. Der Dienst verbindet sich nur mit öffentlichen Adressen. Eine Website im eigenen Netz oder hinter einer Anmeldung kann er nicht crawlen. [Lade dann ihre HTML-Dateien hoch](getting-started.md). |
| Ein Verbindungstest unter **Einstellungen → Betreiber → Anbieter** erreicht niemanden | Erlaube dem Server ausgehende HTTPS-Verbindungen auf Port 443. Ältere Installationen schalten den Zugang einmal ein, siehe [Konto für SEO-Daten](#optionales-dataforseo-konto).                                                    |

Ein Zusatzdienst, der seine Startprüfung nicht besteht, hält die App nicht auf. Sie startet ohne ihn. Behebe die Ursache und wiederhole `start`.

### Eigene Domain oder eigener Proxy

Für einen Server mit eigener Domain führst du die Schritte einzeln aus. Verwende einen privaten übergeordneten Ordner und ein neues Installationsverzeichnis. Die späteren Beispiele auf dieser Seite nutzen dasselbe `--home`.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
node dist/cf.mjs install --home "$HOME/crawl/instance" --origin https://seo.example.org --mode caddy
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Bei einer öffentlichen Domain holt Caddy das Zertifikat. Die Ports 80 und 443 müssen diesen Rechner erreichen. Gibt es schon einen HTTPS-Endpunkt, wähle `--mode nginx`, gib die öffentliche HTTPS-Adresse an und binde die erzeugte Datei `nginx-location.conf` in den passenden Server ein. Prüfe nach einem Proxywechsel Anmeldung, Live-Aktualisierung und Uploadgröße.

### Installation entfernen

Dieser Schritt löscht Dienste, Datenbank und Installationsverzeichnis endgültig. Lege vorher eine Sicherung an, falls du die Daten brauchst. Der Wiederherstellungsschlüssel bleibt erhalten, weil ältere Sicherungen ihn benötigen.

```sh
node dist/cf.mjs remove --home "$HOME/crawl/instance" --confirm
```

Bei fertigen Images führst du `remove --confirm` über den Installer aus. Im Volume liegt danach nur noch der Wiederherstellungsschlüssel.

## Öffentliche Websites crawlen

Der Abrufdienst startet ohne Netzzugang. Prüfungen hochgeladener HTML-Dateien funktionieren sofort. Crawls öffentlicher Websites schaltest du einmal für die ganze Installation ein.

```sh
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --contact crawler@deine-domain.example
```

Danach startet jedes Mitglied mit Schreibrecht unter **Site Audit → Neuer Crawl** die Prüfung der Website seines Workspace. Besuchte Websites sehen die Kontaktadresse im User-Agent. Der Dienst verbindet sich nur mit öffentlichen Adressen und beachtet die robots.txt. Grenzen und die zusätzliche Firewall auf dem Host beschreibt [Netz des Abrufdienstes](public-https.md#netz-des-abrufdienstes). Mit `--disable` schaltest du ihn ab. Eine wiederhergestellte Installation startet ohne ihn.

## Karten für lokale Rankings

Neue Online-Installationen zeigen [OpenFreeMap](https://openfreemap.org/quick_start/) ohne Konto. Der Browser ruft beim Öffnen der Karte Kacheln für das sichtbare Gebiet ab. Dabei sieht der Dienst die IP-Adresse und das Gebiet. Suchbegriffe, Rankings und Ergebnis-URLs bleiben in der Anwendung. Offline-Installationen und wiederhergestellte Systeme starten ohne Hintergrundkarte. Messpunkte, zeitlicher Vergleich, Tabelle und CSV funktionieren auch dann. Der Wechsel des Kartendienstes löst keine neue Rankingmessung aus.

Mit `node dist/cf.mjs maps --home DIR < map-profile.json` wählst du den Dienst für die ganze Installation. Eine laufende Webanwendung startet dabei neu. Lade offene Tabs anschließend neu. Die Datei enthält genau eines der folgenden Profile.

- `{"provider":"openfreemap"}` lädt öffentliche Kartenkacheln.
- `{"provider":"off"}` verhindert externe Kartenabrufe.
- `{"provider":"google","browserKey":"BROWSERSCHLÜSSEL","maximumUsd":"PREIS"}` nutzt die [Maps Static API](https://developers.google.com/maps/documentation/maps-static/usage-and-billing). Gib den geprüften Höchstpreis pro Kartenbild als positive USD-Dezimalzahl mit Punkt in Anführungszeichen an. Die App zeigt den Betrag nur an.

Verwende für Google einen eigenen, auf die Website und die Maps Static API beschränkten [Browserschlüssel](https://developers.google.com/maps/api-security-best-practices). Hinterlege hier weder Server- noch Signaturschlüssel. Jedes neue Bild wird in der App bestätigt. Google erhält dann Mittelpunkt, Zoomstufe, Bildgröße, IP-Adresse und Website-Ursprung. Die Kosten trägt der Betreiber. Setze beim Anbieter ein Abruflimit.

## Optionales DataForSEO-Konto

Trage deinen DataForSEO-Login und das API-Passwort unter **Einstellungen → Betreiber → Anbieter** ein und starte danach den Verbindungstest. Ein Befehl auf dem Server ist nicht nötig. Der Dienst für den Datenkauf arbeitet bei einer neuen Installation wenige Sekunden nach dem Speichern. Das Speichern löst keinen Kauf aus. Der App-Container erreicht für den Verbindungstest das Internet. Datenbank, Worker und Browser erreichen es nicht.

Läuft der Dienst nicht, lehnt die App schon das Preisangebot ab. Führe dann auf dem Server `start` aus und prüfe `services.market` mit `status`.

Ältere und wiederhergestellte Installationen beginnen ohne diesen Dienst. Schalte ihn einmal ein:

```sh
printf '{"external":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
```

Der Befehl ersetzt die gesamte Auswahl optionaler Quellen. Gib deshalb alle Quellen an, die du schon nutzt, siehe [Datenanbieter](providers.md). Nach einer Wiederherstellung trägst du das Konto neu ein. [SEO-Daten einkaufen](market-supplier.md) erklärt Berechtigungen, Tarife und Belege.

## E-Mail-Versand

Der Versand bleibt ausgeschaltet, bis das Betreiberkonto unter **Einstellungen → Betreiber → Anbieter** einen SMTP-Server einrichtet. Trage einen öffentlichen SMTP-Host, Port, `STARTTLS` oder `TLS`, optionale Zugangsdaten und die Absenderadresse ein, speichere und nutze **Testmail senden**. Passwörter werden verschlüsselt und nie an den Browser zurückgegeben. Über **SMTP-Konfiguration entfernen** schaltest du den Versand wieder ab.

Für Resend trägst du `smtp.resend.com` ein, Port 465 mit `TLS` oder 587 mit `STARTTLS`, den Benutzernamen `resend`, einen API-Schlüssel als Passwort und einen Absender auf einer in Resend bestätigten Domain.

**Problem melden** in der oberen Leiste schickt einen Fehler oder eine Hilfeanfrage an die E-Mail-Adresse des Betreiberkontos. Bis SMTP eingerichtet ist, öffnet sich die Meldung im E-Mail-Programm der Person. Sie enthält Beschreibung, Name und E-Mail der meldenden Person, Organisation, Workspace, Pfad der Seite, Version und die letzten drei Fehler mit Code und Referenz. Sitzungen, Schlüssel, Cookies und Eingaben sind nie dabei. Jede Person kann zehn Meldungen pro Stunde senden.

## Registrierung erlauben

Neue Personen brauchen zuerst eine Einladung. Unter **Einstellungen → Betreiber → Registrierung** kannst du erlauben, dass jeder ein Konto anlegt.

- Mit [Mailserver](#e-mail-versand) bestätigt eine neue Person ihre Adresse mit einem Code aus sechs Ziffern. Er gilt 15 Minuten und fünf Versuche.
- Ohne Mailserver gibst du jedes Konto frei. Die Adresse ist dann nicht nachgewiesen, frag die Person also vorher.
- Eine kleine Aufgabe, die der Browser selbst löst, schützt das Formular. Ein fremder Dienst ist nicht beteiligt.
- Nach mehreren Versuchen von einer Adresse oder für ein Konto pausieren Anmeldung und Registrierung eine Weile.
- Unter **Rechtliche Seiten** trägst du die Links zu deinen Nutzungsbedingungen und deiner Datenschutzerklärung ein. Ohne sie zeigt das Formular keinen solchen Hinweis.

Hinter einem eigenen Proxy scheinen alle Besucher von derselben Adresse zu kommen. Lass den Proxy im Header `X-Crawl-Address` die Adresse des Besuchers eintragen und setze `CF_PROXY_ADDRESS=1`. Er muss einen Header ersetzen, den der Besucher selbst mitschickt. Installationen mit den mitgelieferten Proxy-Dateien machen das schon.

## Google Search Console und Google Analytics

Lege in der Google Cloud Console einen OAuth-Webclient mit der Rücksprungadresse `https://DEINE-ADRESSE/api/v1/google/callback` an. Hinterlege `clientId`, `clientSecret` und `testing` in der privaten Anbieterdatei, siehe [Datenanbieter](providers.md). Danach melden sich Mitglieder in der App bei Google an und wählen ihre Property. Die App verlangt nur Leserechte.

## Optionale Besucheranalyse

Umami läuft als ein zusätzlicher Container mit eigener Datenbank im vorhandenen PostgreSQL. Richte zuerst das Inhaberkonto ein und lass die Installation laufen. Halte den Umami-Port privat. Für Besucher muss nur die HTTPS-Adresse der Installation erreichbar sein.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Für den Offline-Betrieb lädst du zuerst das festgelegte Linux-amd64-Image und ergänzt `--offline`. Die Einrichtung ist fertig, wenn `tracking.state` auf `enabled`, `tracking.authenticated` auf `true` und `services.umami` auf `healthy` steht. Wähle in der Besucheransicht deiner Website **Crawl Foundry Tracking**, binde das erzeugte Skript mit Einwilligungssteuerung ein und prüfe einen Seitenaufruf nach Zustimmung.

Mit `--disable` stoppst du die Erfassung. Verschlüsselte Sicherungen enthalten weiterhin beide Datenbanken. Updates erhalten das Profil. Nach einer Wiederherstellung schaltest du es neu ein, verbindest jede Website und ersetzt ihr Skript. Alle Einstellungen beschreibt `templates/tracking.md` im Paket.

## Änderungen an Websites über GitHub

Ein Befehl erlaubt es, Websites mit GitHub-Projekten zu verbinden. Die GitHub-App richtest du danach im Browser ein. [GitHub verbinden](repository-read.md#github-auf-deiner-installation-einrichten) beschreibt beide Schritte, Updates und Sicherungen.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

Weitere Zusatzdienste haben eigene Seiten: [JavaScript-Rendering](renderer.md), [Agenten mit eigenem Modellschlüssel](agent-key.md), [abgeschottete Repository-Prüfungen](repository-read.md#profil-starten-und-zurücknehmen), [Datenanbieter](providers.md) und [Zahlungen](payments.md#für-betreiber).

## Sichern und aktualisieren

Schütze die Installation und den getrennten Schlüssel im benachbarten Ordner `recovery`. Verwahre eine weitere Kopie des Schlüssels getrennt von den Archiven. Ein Snapshot schreibt ein verschlüsseltes Archiv und prüft es mit einer vorübergehenden Wiederherstellung.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs check-recovery --home "$HOME/crawl/instance"
```

- `backup` prüft die Quelle vor dem Export. Nur `snapshot` und `verify-backup` prüfen auch den eingespielten Stand.
- `check-recovery` meldet `clear`, wenn kein offener Vorgang eine Wiederherstellung sperrt. `blocked` nennt den ersten Grund und den nächsten Schritt. `unknown` bedeutet, dass der Nachweis fehlt oder widersprüchlich ist. Beide enden mit Code 2. Der Befehl liest nur.
- Ersetze ein mehr als 24 Stunden altes Archiv auch dann, wenn du es gerade geprüft hast.
- Beispiele für tägliche Sicherungen mit systemd liegen im Paket unter `templates/`. Bei signierten Installationen setzt du dort `CF_RELEASE_PUBLIC_KEY` und `CF_RELEASE_EVIDENCE`. Ändert ein Update Schema oder Protokoll, stelle den Zeitplan auf die installierte Version um.

Wähle vor einem Update einen unbenutzten Archivpfad außerhalb der Installation und bewahre das bisherige Paket auf. Starte das Update mit dem neuen Controller.

```sh
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

Für signierte Versionen gibt es den [Update-Kanal](update-policy.md). Er prüft ein Angebot vor der Installation und aktualisiert nie ohne deine Zustimmung. Wie du eine Sicherung zurückspielst, auf einen anderen Server umziehst oder nach einem Ausfall weitermachst, steht unter [Sicherung wiederherstellen](recovery.md). Ein fortlaufendes Protokoll für Zeitpunkte zwischen zwei Sicherungen beschreibt [Einen benannten Datenbankstand wiederherstellen](wal.md).
