# Crawl Foundry installieren und betreiben

Crawl Foundry läuft auf deinem Rechner. Für die erste Website brauchst du weder ein Cloud-Konto noch einen API-Schlüssel.

Wähle die **Vorabversion 0.0.6** für dein System. Die Installationshilfe prüft deinen Rechner und fragt dich, bevor sie etwas installiert. [Alle Dateien auf GitHub](https://github.com/crawlfoundry/crawlfoundry/releases/tag/v0.0.6-preview.1)

- **[Für Windows herunterladen](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-Setup.exe)** — Öffne `CrawlFoundry-Setup.exe` mit einem Doppelklick. Folge den Schaltflächen im Fenster. Falls Windows neu starten muss, öffne die Datei danach erneut.
- **[Für macOS herunterladen](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-macOS.zip)** — Entpacke `CrawlFoundry-macOS.zip` und öffne `CrawlFoundry.command`. Folge den Hinweisen im Terminal. Fehlt Docker Desktop, kannst du es über ein vorhandenes Homebrew installieren oder die offizielle Anleitung öffnen.
- **[Für Linux herunterladen](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/linux.sh)** — Speichere `linux.sh`. Öffne im Downloadordner ein Terminal und gib `bash linux.sh` ein. Auf unterstützten Ubuntu- und Debian-Versionen kannst du der Installation von Docker dort zustimmen.

Beim ersten Start lädt Docker die benötigten Dienste. Das kann einige Minuten dauern. Sobald der Einmalcode erscheint, öffne auf demselben Rechner die angezeigte Adresse (standardmäßig `http://127.0.0.1:3100`). Gib den Code innerhalb von 15 Minuten ein und behalte ihn für dich. Lege dein Betreiberkonto an und [füge deine erste Website hinzu](getting-started.md#den-ersten-crawl-starten). [Connect](connect.md#verbinden) kannst du auch später einrichten.

**Windows zeigt eine vorhandene Installation?** Öffne oder starte sie im Assistenten. Möchtest du eine zweite Umgebung, wähle **Weitere Installation** und prüfe die vorgeschlagene Adresse. Mit **Getrennt installieren** erhältst du eine eigene Datenbank und ein neues lokales Konto. Die erste Installation bleibt erhalten. Verwende jeweils die im Assistenten angezeigte Adresse.

**Linux oder macOS meldet belegten Speicher oder Port 3100?** Die Installationshilfe schlägt eine eigene Adresse und einen neuen Speicher vor. Bestätige nur, wenn du eine weitere Installation mit eigener Datenbank und neuem Konto brauchst. Mit der Eingabetaste brichst du ab und kannst [deine bisherige Installation weiterverwenden](#dieselbe-installation-weiterverwenden).

**Dein Einrichtungscode fehlt oder ist abgelaufen?** Öffne unter Windows dieselbe Setup-Datei erneut. Wähle **Neuen Code anfordern**, dann **Code kopieren**. Der bisherige Code wird ungültig. Hast du bereits ein Konto, wähle **Im Browser öffnen** und melde dich an. Unter macOS und Linux kannst du mit [dem Befehl für einen neuen Code](#dieselbe-installation-weiterverwenden) fortfahren.

**Eine andere Festplatte nutzen?** Wenn Docker Desktop unter Windows fehlt, kannst du vor der Installation **Laufwerk wählen**. Das richtet den gemeinsamen Docker-Speicher dort ein. Bei vorhandenem Docker betrifft ein Umzug alle Docker-Projekte. Sichere sie zuerst. Den Speicherort findest du in Docker Desktop unter [Windows](https://docs.docker.com/desktop/features/wsl/) bei **Settings → Resources → Advanced**, auf dem [Mac](https://docs.docker.com/desktop/troubleshoot-and-support/faqs/macfaqs/) bei **Settings → VM resources → Disk image location**. Unter Linux verwendet die Installation den Speicher der lokalen Docker-Engine.

**Wo sind meine Daten?** Docker speichert die Installation im Volume `crawlfoundry` und die Datenbank in einem eigenen Volume. Die Dateien im Downloadordner brauchst du zum Speichern deiner Arbeit nicht. Behalte die Docker-Volumes und das ursprüngliche Image. [Sichere deine Daten](#sichern-und-aktualisieren) und verwahre den Wiederherstellungsschlüssel getrennt, bevor du Docker zurücksetzt oder auf einen anderen Rechner wechselst.

**Du möchtest eine bestehende Installation nutzen?** Öffne ihre Adresse im Browser. Wähle **Konto erstellen**, falls die Schaltfläche angezeigt wird. Gib deine E-Mail-Adresse und ein Passwort mit mindestens 12 Zeichen ein. Fragt die App nach einem Code, lass den Tab offen und gib dort innerhalb von 15 Minuten die sechs Ziffern aus der E-Mail ein. Unter **Deine erste Website** kannst du deine Seite hinzufügen. Wenn du schon ein Konto hast, nutze **Anmelden** oder **Passwort vergessen?** auf derselben Installation.

## Fertige Images installieren

Für die manuelle Installation brauchst du Docker Desktop oder Docker Engine mit Linux-Containern auf AMD64 oder ARM64. Git, Node.js und ein GitHub-Konto sind dafür nicht nötig. Wenn du am Code arbeiten möchtest, [baue die Software aus den Quellen](#mit-einem-befehl-installieren). Ein direkter Wechsel von dieser Vorabversion zur ersten stabilen Version ist noch nicht geprüft.

**Lass echte Zahlungen in dieser Vorabversion ausgeschaltet.** Wenn du eine ältere Installation mit Zahlungen aktualisierst, [prüfe zuerst alle offenen Erstattungen](payments.md).

<details>
<summary>Für Fortgeschrittene – direkt mit Docker installieren</summary>

### Den Installer prüfen

Öffne ein Terminal auf dem Rechner, auf dem Docker läuft. Prüfe mit `docker version`, ob ein Client und ein Linux-Server angezeigt werden. Der Installer legt über den [Docker-Socket](https://docs.docker.com/engine/security/) Dienste und Volumes an. Damit hat er Kontrolle über deine Docker-Umgebung.

Installiere [Cosign](https://docs.sigstore.dev/cosign/system_config/installation/) und führe den folgenden Befehl aus. Er prüft die Signatur genau dieses Images und die Herkunft aus dem [Build des Projekts](https://github.com/crawlfoundry/crawlfoundry/actions/runs/52772747410).

```sh
cosign verify ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd --certificate-identity https://github.com/crawlfoundry/crawlfoundry/.github/workflows/images.yml@refs/heads/main --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Fahre nur bei erfolgreicher Prüfung fort. Die lange Kennung nach `@sha256:` legt in beiden Befehlen dasselbe Image fest. Die Signatur bestätigt die Herkunft des Builds. Das separat signierte Installationspaket für die stabile Version steht noch aus.

### Die Dienste starten

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd install
```

1. Warte, bis das Terminal die Adresse und einen Einmalcode anzeigt. Öffne auf diesem Rechner `http://127.0.0.1:3100`. Halte den Code geheim und gib ihn innerhalb von 15 Minuten ein.
2. Lege mit Name, E-Mail-Adresse und Passwort das Betreiberkonto an. Folge der [Einrichtung](#deine-installation-einrichten) und [füge eine Website hinzu](getting-started.md#den-ersten-crawl-starten).
3. Verwahre den Wiederherstellungsschlüssel getrennt und [prüfe eine Sicherung](#sichern-und-aktualisieren), bevor du dich auf die Installation verlässt. Docker speichert die Installation im Volume `crawlfoundry`. Behalte es beim Stoppen und Neustarten.

</details>

### Dieselbe Installation weiterverwenden

Ersetze für `code`, `status`, `stop` und `start` das letzte Wort `install` im Docker-Befehl. Gib für eine benannte Installation bei jedem Aufruf `--name NAME` an. Das ist der Name des Docker-Volumes. `--home DIR` gilt für den Betrieb aus dem Quellcode.

| Was du vorhast                                  | Was du hinter die Image-Kennung schreibst |
| ----------------------------------------------- | ----------------------------------------- |
| Neuen Einrichtungscode anzeigen                 | `code`                                    |
| Dienste, Einrichtung und Sicherungen prüfen     | `status`                                  |
| Dienste stoppen und Daten behalten              | `stop`                                    |
| Dieselbe Installation starten                   | `start`                                   |
| Für eine **neue** Installation Port 3200 wählen | `install --origin http://127.0.0.1:3200`  |

Nach der Installation kann `status` den Rückgabewert 2 liefern, solange das Betreiberkonto oder die erste geprüfte Sicherung fehlt. Prüfe `database.installed`, `backup` und die einzelnen Dienste. Führe `status` nach Einrichtung und Sicherungsprüfung erneut aus.

- Wähle für eine zweite Installation einen anderen Port und ergänze bei **jedem** Befehl für sie denselben eigenen Namen mit `--name NAME`.
- Lege einen geschützten Ordner für den Schlüssel an. Ergänze **vor** der Image-Kennung `-v "$HOME/crawl-keys:/keys"` und dahinter `recovery-key --directory /keys`. Binde für Archive einen getrennten Ordner ein. Der Installer entfernt seinen eigenen Container nach jedem Befehl.
- Für eine eigenständige Installation lass `--connect` weg. Möchtest du [beim Installieren verbinden](connect.md#beim-installieren-verbinden), verwende den persönlichen Befehl aus deinem Cloud-Konto.
- Lokales Umami, JavaScript-Rendering und der Bau aus dem Quellcode benötigen derzeit AMD64.

**Dateien und Eingaben in Docker.** Setze `IMAGE` in den folgenden Shell-Beispielen auf die oben geprüfte vollständige Adresse einschließlich `@sha256:…`. Wenn ein Befehl eine Datei über `<` oder Daten über `|` einliest, braucht `docker run` die Option `-i`. Verwende dafür kein `-t`. Das folgende Beispiel liest dein [Kartenprofil](#karten-für-lokale-rankings) für die Standardinstallation ein und startet die Webanwendung neu.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" maps < map-profile.json
```

**Dateipfade** wie `--archive` oder `--key` müssen im Container erreichbar sein. Binde für eine [Wiederherstellung](recovery.md) nur die benötigten Dateien ein. Eingabedateien dürfen schreibgeschützt sein. Für den Export von Schlüsseln und Sicherungen brauchst du ein beschreibbares Ziel.

## Mit einem Befehl installieren

Der folgende Befehl baut die Software aus dem Quellcode. Dafür brauchst du Git, Node.js 24.15 oder eine neuere 24er-Version mit Corepack sowie Docker mit Linux-Containern auf AMD64 und dem Compose-Plugin. Starte in einem Ordner, in dem es noch kein Verzeichnis `crawlfoundry` gibt. Beim ersten Start werden Abhängigkeiten und Basis-Images geladen. Plane dafür einige Minuten ein.

```sh
git clone https://github.com/crawlfoundry/crawlfoundry.git &&
  cd crawlfoundry &&
  node deploy/start.mjs
```

Der Befehl prüft Docker, baut das Paket, richtet die Dienste ein und öffnet `http://127.0.0.1:3100`. Gib dort innerhalb von 15 Minuten den Einmalcode aus dem Terminal ein, danach deinen Namen, deine E-Mail-Adresse und ein Passwort. Damit bist du Betreiber, und die [Einrichtung](#deine-installation-einrichten) führt dich durch alles Weitere. Halte den Code geheim. Einen neuen erzeugt `node dist/cf.mjs code`.

- Port 3100 ist belegt: `node deploy/start.mjs --port 3200`. Nach der Installation steht der Port fest.
- Anderes Datenverzeichnis: Ergänze `--home DIR` hier und bei allen späteren Befehlen. Vorgabe ist `.local/crawlfoundry` im Quellordner. Der Wiederherstellungsschlüssel liegt daneben in `.local/recovery`.
- Neuer Stand: `git pull --ff-only` und danach `node deploy/start.mjs --update`. Daten und Schlüssel bleiben, siehe [Aus dem Quellcode aktualisieren](#aus-dem-quellcode-aktualisieren).
- `node deploy/start.mjs --check` prüft Node.js, den lokalen Docker-Kontext, die Linux-Engine und das Compose-Plugin, ohne etwas zu installieren. Bei einem entfernten Docker-Kontext stoppt die Installation vor dem ersten Image-Download. Mit `--build` baust du das Paket ohne Docker-Zugriff. Mit `--no-browser` bleibt der Browser zu. Für `--offline` müssen alle Basis-Images vorhanden sein.

Unter Windows unterstützt `deploy/start.ps1` die Optionen `-CheckOnly`, `-Port`, `-Update`, `-Offline` und `-NoBrowser`. Für `--home` oder `--build` verwende direkt `node deploy/start.mjs`.

Danach kannst du [die Einstellungen für Website-Crawls prüfen](#öffentliche-websites-crawlen) und [eine Sicherung anlegen](#sichern-und-aktualisieren).

## Deine Installation einrichten

Die Einrichtung stellt auf jeder Seite eine Frage und zeigt rechts, was deine Antwort verändert. Pflicht ist nur das Betreiberkonto. Jede andere Seite hat **Später** oder behält die Vorauswahl.

1. **Konto:** der Einmalcode, danach dein Name, deine E-Mail-Adresse und ein Passwort. Unter **Sprache** wählst du Deutsch oder Englisch. Dein Konto übernimmt das helle oder dunkle Aussehen, das du gewählt hast. Ohne Auswahl gilt die Einstellung deines Geräts.
2. **Plattform:** wofür du Crawl Foundry nutzt, welche Module alle sehen und wer ein Konto anlegen darf.
3. **Dienste:** was schon läuft, woher SEO-Daten, KI und E-Mail kommen und welche weiteren Zugänge du verbindest, zum Beispiel Google, Bing oder GitHub. Jeder öffnet sein geführtes Fenster an Ort und Stelle. Nach einer Anmeldung beim Anbieter bist du wieder auf derselben Seite. Bei einer Plattform kommt eine Seite dazu, wie deine Kunden bezahlen.
4. **Start:** Links zu deinen rechtlichen Seiten, die danach unter der Anmeldung stehen, und deine erste Website mit der ersten Prüfung.

Bei einer reservierten Adresse wie `studio.example` legt die Einrichtung die Website an und erklärt, warum keine öffentliche Prüfung möglich ist. Du kannst direkt weitermachen und [exportierte Dateien prüfen](getting-started.md#exportierte-html-dateien-prüfen).

Unter **Dienste** kannst du mit [Crawl Foundry Connect](connect.md#verbinden) starten, sobald deine Installation die Verbindung unterstützt. Connect ist vorausgewählt. Wähle **Verbinden**, um die freigeschalteten Dienste ohne eigene Schlüssel zu nutzen. Freigeschaltete Anfragen, Texte und E-Mails gehen dann durch Connect. Darunter trägst du einen eigenen Mailserver ein oder richtest mit **Eigene Zugänge** Anbieter selbst ein. Mit **Später** kannst du sofort kostenlos starten.

Mit **Pause** verlässt du die Einrichtung auf jeder Seite. Das Dashboard zeigt dann **Weiter einrichten** und öffnet dieselbe Seite wieder. Keine andere Seite wartet darauf. Später findest du alles unter **Einstellungen → Betreiber → Übersicht** mit einer Kachel je Thema. Ein Klick ändert genau diese Seite.

Du kannst den Einmalcode vorab prüfen. Er bleibt gültig, bis er abläuft oder du dein Konto anlegst. Du kannst deinen Namen angeben und Deutsch oder Englisch wählen. Ohne Auswahl übernimmt der Server die Sprache deines Browsers, falls er sie unterstützt. Sonst verwendet er Englisch. Kann deine Installation Besucher anhand ihrer Adresse unterscheiden, hast du für die Prüfung und das Anlegen des Kontos zusammen 30 Versuche pro Stunde. Bei einer gemeinsamen Adresse sperren fremde Fehlversuche dich nicht aus.

Nur als angemeldeter Betreiber kannst du Schritte überspringen, deinen Stand speichern, später weitermachen und Module vorgeben. Die Wahl zwischen Team, Agentur und Plattform öffnet weder die Registrierung noch den Verkauf und löst keine Käufe aus. Bestehende Installationen gelten als eingerichtet.

Neue Websites übernehmen deine Modulauswahl. Übernimmst du sie für alle Websites, ersetzt sie frühere Vorgaben. Ausgeblendete Module behalten ihre Daten. Ihre Zeitpläne ruhen. Auf den betroffenen Websites starten dafür keine neuen Käufe oder Agentenläufe. Solange du Berichte ausblendest, lassen sie sich auch über öffentliche Links nicht öffnen. Eigene Einschränkungen jeder Organisation bleiben erhalten.

Du kannst Crawls, Suchvorschläge, Hintergrundarbeit und automatische Sicherungen während der Einrichtung erneut prüfen. Du kannst weitermachen, während du auf die erste geprüfte Sicherung wartest. Ist die Sicherung nicht verfügbar oder ausgeschaltet, prüfe die [Einstellungen zur Sicherung](#sichern-und-aktualisieren). Ist sie überfällig, prüfe, ob der Dienst läuft. Ist sie fehlgeschlagen, folge dem Hinweis zur Sicherung.

Nach der Verbindung siehst du die verfügbaren Dienste. Je nach Freigabe bietet [Connect](connect.md) Hilfe beim Schreiben und Antworten aus der Gemini-App an. Deinen eigenen Gemini-Schlüssel nutzt die Installation direkt. Connect kann Kontomails und Hinweise verschicken. Das Verbinden ist kostenlos. Vor jedem Kauf siehst du den Höchstpreis.

Hinweise zu Agentenläufen und Sicherungen erhältst du in der Sprache deines Betreiberkontos. Ohne gespeicherte Sprachwahl erhältst du beide Sprachen in einer E-Mail.

## Starten, stoppen und prüfen

```sh
node dist/cf.mjs stop
node dist/cf.mjs start
node dist/cf.mjs status
```

Standardmäßig laufen Caddy, Anwendung, PostgreSQL, Sicherungsdienst, Worker, Mail-Worker, Abrufdienst, der Dienst für den Datenkauf und Valkey. Nur der lokale Anwendungsport wird veröffentlicht. Nach einem Neustart von Docker oder des Rechners laufen sie wieder an, sofern du sie nicht gestoppt hast. `status` liefert bei Handlungsbedarf Code 2. Das gilt auch für eine neue Installation ohne geprüfte Sicherung.

Bei einer neuen regulären Online-Installation startet zusätzlich der getrennte Dienst `suggestions` mit Google Web. Du brauchst dafür kein Konto. Die Keyword-Recherche sendet beim Tippen oder beim Start einer Recherche Suchbegriff, Land und Sprache an Google. Bei Updates, Wiederherstellungen, Offline-Installationen, Cloud und Connect schaltet sich der Dienst nicht von selbst ein. Fällt er aus, startet die App trotzdem. Prüfe mit `status` den Eintrag `services.suggestions` und führe `start` erneut aus. [Vorschläge abschalten oder Quelle wechseln](providers.md#keyword-vorschläge).

In der App zeigt **Einstellungen → Betreiber → System**, ob Aufträge, Crawls und die Seitenvorschau laufen und was du tun kannst, wenn nicht. Dort schaltest du auch Suchvorschläge ein und aus. Öffnen kann die Seite nur das Betreiberkonto. Für Aufträge und Crawls zählt eine Meldung innerhalb der letzten 45 Sekunden. Einrichtung und System prüfen auch, ob der Dienst für Suchvorschläge verbunden ist. `status` zeigt den Sicherungsdienst unter `services.backup`. Wenn du ihn ausgeschaltet hast, steht dort `disabled`.

### Abgebrochene Erstinstallation

Prüfe, ob Docker läuft, und gib PostgreSQL Zeit zum Starten. Wiederhole `install` mit demselben Paket, Verzeichnis und denselben Einstellungen. Nur vor der ersten Einrichtung der Tabellen darf die Installation ihr eigenes unvollständiges Volume neu anlegen. Dafür muss PostgreSQL bestätigen, dass die Datenbank `crawl` fehlt. Eine Zeitüberschreitung löst das nie aus. Scheitert die Prüfung, bewahre Verzeichnis und Volume auf. Prüfe das Protokoll von PostgreSQL. Bei einer leeren Erstinstallation beende die alte mit `stop`, damit PostgreSQL nicht weiter neu startet, und wähle ein neues Verzeichnis. Bei vorhandenen Daten [spiele eine geprüfte Sicherung](recovery.md) in ein neues Verzeichnis ein.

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

Wenn du eine eigene Domain nutzt, führe nach dem Klonen im Ordner `crawlfoundry` die folgenden Befehle anstelle von `node deploy/start.mjs` aus. Ersetze `seo.example.org` durch deine Domain. Verwende einen privaten übergeordneten Ordner und ein neues Installationsverzeichnis. Die späteren Beispiele auf dieser Seite nutzen dasselbe `--home`.

```sh
node deploy/start.mjs --check &&
  node deploy/start.mjs --build &&
  node dist/cf.mjs install --home "$HOME/crawl/instance" --origin https://seo.example.org --mode caddy &&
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

Wenn du Crawl Foundry online auf deinem Server neu installierst, sind Crawls öffentlicher Websites ohne Kontaktadresse eingeschaltet. Mit Schreibrecht startest du unter **Site Audit → Neuer Crawl** die Prüfung der Website deines Workspace. Updates und Neustarts behalten deine Wahl bei. Nach einer Offline-Installation oder Wiederherstellung sind Crawls aus. Hochgeladene HTML-Dateien kannst du immer prüfen.

Wähle einen Befehl für die ganze Installation. `--disable` schaltet Crawls aus. `--enable` schaltet sie ohne Kontaktadresse ein. Mit `--contact` aktivierst du Crawls und gibst eine öffentliche Adresse an.

```sh
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --disable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --enable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --contact crawler@deine-domain.example
```

Bei [fertigen Images](#fertige-images-installieren) ersetzt du `install` im Docker-Befehl durch `crawler --disable`, `crawler --enable` oder `crawler --contact ADRESSE`. Falls du bei der Installation `--name` angegeben hast, verwende wieder denselben Namen.

Kann der Abrufdienst seine Abschirmung nicht bestätigen, läuft die Installation durch und `diagnostics.crawl` bleibt `false`. Prüfe die Schutzvorgaben für den Container, auch seccomp. Starte den Abrufdienst nach der Korrektur neu. Hast du `site` genutzt, [entferne die Vorschau](public-https.md#statische-dateien-ohne-internet-prüfen) mit `site --disable`, bevor du `crawler --enable` ausführst.

Besuchte Websites sehen nur die Adresse, die du dafür angibst. Der Dienst verbindet sich nur mit öffentlichen Adressen und beachtet die robots.txt. Mehr zu [Grenzen und Firewall](public-https.md#netz-des-abrufdienstes).

## JavaScript-Darstellung

Das veröffentlichte Paket für Linux auf x64 enthält die [JavaScript-Darstellung](renderer.md). Sobald die anderen Dienste laufen, prüft die Installation, ob zwei Prozessorkerne und 1 GiB Arbeitsspeicher frei sind. Für den Download brauchst du 4 GiB freien Speicherplatz einschließlich der Reserve für die Grundinstallation. Erst dann lädt die Installation den im signierten Paket festgelegten Browser herunter (etwa 500 MB). Ohne Internet nutzt sie nur eine vorhandene Kopie. Auf ARM64 oder bei Platzmangel läuft die Installation mit HTML-Prüfungen weiter.

Der Browser läuft abgeschirmt und ohne Netzzugang. Unter **System → Dienste** siehst du das Ergebnis der letzten Prüfung. Sie findet etwa einmal pro Minute statt. Mit `status` prüfst du den Dienst sofort. Der Browser startet mit Docker neu. Scheitert er beim Einrichten, Starten oder Aktualisieren dreimal, hält die Installation ihn an und speichert den Grund. Behebe die Ursache und führe `start` aus. Auch das nächste Update versucht es erneut.

Mit `node dist/cf.mjs renderer --home DIR --disable` schaltest du den Dienst auch für spätere Starts und Updates aus. Mit `--enable` statt `--disable` prüfst du den Rechner erneut. Beim veröffentlichten Paket ersetzt du `install` durch `renderer --disable` oder `renderer --enable`. Dein selbst gewähltes Abbild bleibt bei Updates erhalten, bis ein Paket ein eigenes mitbringt. Ältere Versionen haben das Abschalten nicht gespeichert. Soll der Dienst aus bleiben, schalte ihn nach dem Update noch einmal aus.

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

Beim [Versand über Connect](connect.md#e-mail-über-connect) erhält Resend die Adresse und die Nachricht einschließlich Code und speichert die E-Mail-Daten 30 Tage. Connect speichert Zustelldaten und einen geschützten Prüfwert der Adresse 30 Tage. Auf der Sperrliste bleibt der Prüfwert, bis die Sperre aufgehoben wird. Deine eigene Sperre kannst du über den Link in der E-Mail innerhalb von 30 Tagen aufheben.

Eine aktive Verbindung mit Connect kann Codes für Registrierung, Passwort und neue Adresse sowie Betreiberhinweise auch ohne Guthaben verschicken. Connect erhält die Empfängeradresse, Sprache, Nachrichtenart, eine Kennung und bei Bedarf den Code. Es meldet, ob der Versand geklappt hat. Dein Passwort und die Bestätigung aus deinem Browser bleiben bei dir. Fordere bei einem Ausfall einen neuen Code an. Ohne Versand hilft dir der Betreiber [beim Zugang zu deinem Konto](account.md).

Dein eigener Mailserver hat Vorrang. [Kundenberichte](connect.md#kundenberichte) kannst du nach dem Ja des Empfängers über Connect senden. Nur dein eigener Mailserver verschickt auch Notizen und PDFs. [Connect](connect.md#einladungen-und-website-übergaben) kann Einladungen und Website-Übergaben verschicken, wenn deine Installation eine bestätigte öffentliche HTTPS-Adresse hat. Die Prüfung läuft automatisch. Im Heimnetz oder auf deinem Rechner kannst du den Link kopieren und selbst weitergeben. Wähle **Einstellungen → Betreiber → Anbieter → Eigener Mailserver → Einrichten**. Das Fenster prüft jeden Schritt beim Mailserver selbst: Server und Port, die Anmeldung, den Absender und zuletzt eine Testmail an dich. Die Verschlüsselung findet es allein, `STARTTLS` oder `TLS`. Meldet es immer, dass der Server nicht antwortet, fehlt einer Installation aus einer früheren Version vielleicht noch der [Zugang nach außen](#optionales-dataforseo-konto). Passwörter werden verschlüsselt und nie an den Browser zurückgegeben. Später ist dasselbe Fenster die Übersicht. Dort änderst du einzelne Angaben oder entfernst den Server mit **Entfernen**. Mit **Testmail** prüfst du ihn jederzeit direkt über der Liste. Danach kann Connect wieder Kontomails verschicken.

Für Resend trägst du `smtp.resend.com` ein, Port 465 oder 587, den Benutzernamen `resend`, einen API-Schlüssel als Passwort und einen Absender auf einer in Resend bestätigten Domain.

**Problem melden** schickt einen Fehler oder eine Hilfeanfrage an die E-Mail-Adresse des Betreiberkontos. Bis SMTP eingerichtet ist, öffnet sich die Meldung im E-Mail-Programm der Person. Sie enthält Beschreibung, Name und E-Mail der meldenden Person, Organisation, Workspace, Pfad der Seite, Version und die letzten drei Fehler mit Code und Referenz. Sitzungen, Schlüssel, Cookies und Eingaben sind nie dabei. Jede Person kann zehn Meldungen pro Stunde senden.

## Registrierung erlauben

Neue Personen brauchen zuerst eine Einladung. Unter **Einstellungen → Betreiber → Registrierung** kannst du erlauben, dass jeder ein Konto anlegt.

- Du kannst die Registrierung schließen, jedes Konto selbst freigeben oder einen Code per E-Mail verlangen. Einladungen in eine Organisation bleiben davon unabhängig. Für eine offene Registrierung musst du auch das Anlegen von Organisationen erlauben.
- Mit [E-Mail-Versand](#e-mail-versand) gilt der sechsstellige Code 15 Minuten und drei Versuche. Fehlt der Versand, gibst du Konten selbst frei, bis er bereit ist. Prüfe die Adresse vorher selbst. Wählst du ausdrücklich die eigene Freigabe, bleibt sie auch mit Versand aktiv. Wenn du die Registrierung schließt und wieder öffnest, bleibt deine letzte Wahl erhalten. War die Registrierung ohne ausdrückliche Wahl offen, wechselt sie beim Einrichten eines eigenen Mailservers automatisch auf Codes. Für Connect wählst du die Registrierung per Code selbst. Die Liste kennzeichnet unbestätigte Adressen. Deine Freigabe bestätigt die Adresse nicht. Nach sieben Tagen läuft die Anfrage ab. Auch bei geöffneter Liste kannst du sie dann weder freigeben noch ablehnen. Codes für die öffentliche Registrierung gelten nur, solange du die Registrierung per Code erlaubst.
- Codes, Einladungen und Betreiberhinweise folgen der Sprache des Kontos. Neue Personen erhalten die Sprache der Anfrage.
- Eine kleine Aufgabe, die der Browser selbst löst, schützt das Formular. Ein fremder Dienst ist nicht beteiligt.
- Nach mehreren Versuchen von einer Adresse oder für ein Konto pausieren Anmeldung und Registrierung eine Weile.
- Links zu Nutzungsbedingungen, Datenschutzerklärung und Impressum sind freiwillig. Verwende für jeden Link HTTPS.

Warnt die Einrichtung vor gemeinsamen Anmeldegrenzen, kann deine Installation die Netze der Besucher nicht unterscheiden. Dann entfällt die Grenze von drei Codeanfragen je Adresse und Netz. Die Grenze von zehn je Adresse in 24 Stunden bleibt. Lass den Proxy im Header `X-Crawl-Address` die Adresse des Besuchers eintragen und setze `CF_PROXY_ADDRESS=1`. Er muss einen Header ersetzen, den der Besucher selbst mitschickt. Installationen mit den mitgelieferten Proxy-Dateien machen das schon.

## Google Search Console und Google Analytics

In der Cloud ist Google freiwillig. Wenn du Suchdaten verbindest, fragt die App nur nach Leserechten für die Search Console. Google Analytics kannst du separat unter Besucher verbinden.

Wähle unter **Einstellungen → Betreiber → Anbieter** bei Google **Einrichten**. Das Fenster führt dich in dieser Reihenfolge:

1. Für Suchdaten genügt die **Search Console API**. Aktiviere die beiden Analytics-APIs nur, wenn du auch Google Analytics nutzen möchtest.
2. **App:** Trage Crawl Foundry als App ein, öffne sie für alle Google-Konten und veröffentliche sie. Im Testmodus lässt Google nur eingetragene Testkonten hinein, und jeder Zugang endet nach sieben Tagen.
3. Öffne in der [Google Auth Platform](https://console.cloud.google.com/auth/clients) den bestehenden Webclient oder lege eine Webanwendung an. Übernimm die angezeigte Rückgabeadresse ohne Änderungen in die autorisierten Weiterleitungs-URIs. Unter HTTPS endet sie auf `/api/v1/google/callback`. Kopiere Kennung und Geheimnis in die Betreibereinstellungen.
4. Melde dich selbst an und erlaube Crawl Foundry den Lesezugriff für die gewünschten Dienste. Die Probe allein verbindet noch keine Website.

Öffne in der gewünschten Website **Einstellungen → Verbindungen → Google-Suche**. Wähle die vorhandene Property, deren Domain oder URL-Präfix zur Website passt. Prüfe nach dem ersten Abruf die angezeigte Property und den Zeitraum. Wiederhole die Auswahl für jede weitere Website. Die Autovervollständigung beim Tippen nutzt einen separaten Dienst.

Scheitert die Anmeldung, folge dem Hinweis nach deiner Rückkehr. Bleibst du bei Google, meldet die Einrichtung nach einer Minute die fehlende Rückkehr. Prüfe die Rückgabeadresse, die Kennung und die Liste der Testkonten. Solange die Anmeldung gültig ist, kannst du sie auch später abschließen.

Schalte für Suchdaten die [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) ein. Für Analytics brauchst du die [Admin API](https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com) und die [Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com). Du kannst bei einer Anmeldung beiden Diensten Leserechte geben. Erlaubst du nur einen Dienst, kannst du für ihn trotzdem eine Property auswählen. Erneuerst du beide Rechte, bleiben die Websites verbunden. Nimm dafür dasselbe Google-Konto. Sieht ein Konto die verbundene Property nicht, wird es abgelehnt und der bisherige Zugang bleibt. Trennst du ein Konto, bleibt das andere aktiv. Google beendet immer alle Zugänge einer Person zu dieser Installation auf einmal. Deshalb bittet Crawl Foundry erst dann um den Widerruf, wenn in der ganzen Installation kein Google-Konto mehr verbunden ist. Vorher kannst du den Zugriff in deinem Google-Konto entfernen. Das trennt hier alle Konten dieser Person. Unter [Datenanbieter](providers.md) erfährst du, wann eine vorhandene Datei gilt.

## Optionale Besucheranalyse

Wenn du [Besucher mit Connect misst](connect.md#besucher-mit-connect-messen), überspringe diesen Schritt. Die Browser deiner Besucher erreichen den Messserver von Connect direkt. Deine Installation braucht dafür nur ausgehendes HTTPS und kann auf `localhost` bleiben. Die lokale Sicherung enthält bereits abgerufene Berichte. Die Umami-Datenbank von Connect wird separat betrieben.

Für die Messung auf deinem eigenen Server läuft Umami als zusätzlicher Container mit eigener Datenbank im vorhandenen PostgreSQL. Richte zuerst das Inhaberkonto ein und lass die Installation laufen. Halte den Umami-Port privat. Für Besucher muss nur die HTTPS-Adresse der Installation erreichbar sein.

**Mit Docker.** Setze `IMAGE` auf die [geprüfte Image-Adresse](#fertige-images-installieren) deiner Installation. Das Beispiel verwendet das Standardvolume `crawlfoundry`. Bei einem anderen Namen ersetze ihn in beiden Befehlen. Unter `127.0.0.1` kannst du die Messung nur auf demselben Rechner testen. Für Besuche von außen braucht die Installation eine öffentlich erreichbare HTTPS-Adresse.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" tracking --name crawlfoundry &&
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name crawlfoundry
```

**Mit dem Installationsverzeichnis.** Verwende den Pfad deiner Installation.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance" &&
  node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Für den Offline-Betrieb lädst du zuerst das festgelegte Linux-amd64-Image und ergänzt `--offline`. Die Einrichtung ist fertig, wenn `tracking.state` auf `enabled`, `tracking.authenticated` auf `true` und `services.umami` auf `healthy` steht. Wähle in der Besucheransicht deiner Website **Crawl Foundry Tracking**. Ist Connect vorausgewählt, öffne zuerst **Andere Optionen**. Für [Skript und Einwilligung](connect.md#skript-und-einwilligung-einrichten) folgst du den Schritten ab **Skript kopieren**. Der Messserver ist hier deine eigene Installation.

Ergänze beim Befehl `tracking` die Option `--disable`, um die Erfassung auf deinem eigenen Server zu stoppen. [Über Connect eingerichtete Messungen beendest du separat](connect.md#käufe-anhalten-messung-beenden-oder-neu-starten). Verschlüsselte Sicherungen enthalten weiterhin beide lokalen Datenbanken. Updates erhalten das Profil. Alle Einstellungen beschreibt `templates/tracking.md` im Paket.

Nach einer [Wiederherstellung](recovery.md) bleibt die Messung zunächst aus. **Trenne die Quelle nicht, wenn du deine Berichte behalten möchtest.** Ab 0.0.3 kannst du den bisherigen Zähler bestätigen und das Skript ersetzen. In der Docker-Vorabversion 0.0.2 lässt du die Quelle dafür pausiert.

## Änderungen an Websites über GitHub

Ein Befehl erlaubt es, Websites mit GitHub-Projekten zu verbinden. Die GitHub-App richtest du danach im Browser ein. [GitHub verbinden](repository-read.md#github-auf-deiner-installation-einrichten) beschreibt beide Schritte, Updates und Sicherungen.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

Weitere Zusatzdienste haben eigene Seiten: [JavaScript-Rendering](renderer.md), [Agenten mit eigenem Modellschlüssel](agent-key.md), [abgeschottete Repository-Prüfungen](repository-read.md#profil-starten-und-zurücknehmen), [Datenanbieter](providers.md) und [Zahlungen](payments.md#für-betreiber).

## Sichern und aktualisieren

Docker startet die Sicherung bei der Installation und nach dem Update automatisch. Wenn du sie ausschaltest, bleibt sie auch nach Updates aus. Die erste Sicherung folgt kurz nach der Einrichtung, danach täglich um 02:00 Uhr UTC. Verpasste Läufe holt der Dienst beim Start nach. Jede verschlüsselte `.cfb` enthält die Datenbank, die Dateien der Oberfläche und bei eingerichteter Besucherzählung auch deren Datenbank. Der Dienst spielt jede Sicherung zur Prüfung getrennt ein. Er behält sieben Tagesstände und vier ältere Wochenstände im eigenen Speicher `backups`. Nach einem Fehler bleiben ältere Sicherungen erhalten. Je nach Größe deiner Datenbanken hat ein Lauf zwei bis 19 Stunden Zeit. Der Dienst rechnet mit 5 MiB pro Sekunde, weil er die Daten mehrfach liest, schreibt und prüft. Nach einem Abbruch beginnt der nächste Versuch nach 15 Minuten. Bei weiteren Fehlern verdoppelt sich die Wartezeit bis auf sechs Stunden. Nach 36 Stunden ohne geprüfte Sicherung erhältst du einmal einen Hinweis, auch wenn der Sicherungsdienst stillsteht. Dafür muss die Auftragsverarbeitung laufen. Nach einem Neustart bleiben höchstens zwei Stunden zum Nachholen. Die Frist beginnt mit der ersten Feststellung und läuft bei weiteren Neustarts weiter. Der Sicherungsdienst prüft alle 20 Sekunden, ob du eine Sicherung angefordert hast, auch nach einem Verbindungsfehler.

Unter **Einstellungen → Betreiber → System** siehst du, wann zuletzt gesichert und geprüft wurde, wann die nächste Sicherung folgt und wie viele Stände es gibt. **Jetzt sichern** startet sofort eine Sicherung. Schlägt eine fehl, stehen dort der Grund und der nächste Schritt. Für den zweiten Ort zeigt dir die Seite den passenden Befehl.

**Docker-Vorabversion 0.0.2.** Der Befehl `providers` hält den Sicherungsdienst an. Warte vor dem Aufruf, bis eine laufende Sicherung abgeschlossen ist. Eine spätere Meldung über einen Abbruch kann einen anderen Lauf betreffen als deine letzte geprüfte Kopie. Bewahre diese Kopie auf, prüfe die Zeitpunkte und starte nach der Änderung bei Bedarf mit **Jetzt sichern** einen neuen Lauf. Vergewissere dich, dass die neue Sicherung geprüft ist.

Braucht die Sicherung rechnerisch mehr als 19 Stunden (ab rund 334 GiB insgesamt), meldet der Dienst das vor dem Export. Richte eine eigene Sicherung ein. Mit `backup-export` kopierst du vorhandene Archive auf ein anderes Laufwerk. Erstelle neue Stände mit `snapshot` nach eigenem Zeitplan oder nutze die [Sicherung mit WAL](wal.md).

Der Dienst prüft offene Aufträge vor dem Entschlüsseln und erneut im Datenstand der Sicherung. Er wartet jeweils 15 Minuten und meldet sich nach sechs Stunden. Warte bei laufenden Connect-Verkäufen auf den Beleg. Bleibt ein Verkauf ungeklärt, starte `check-recovery` auf der ursprünglichen Installation und [prüfe die Rechnung](connect.md#offene-verkäufe). Beide Fälle sperren die Sicherung. Bei bezahlten Website-Prüfungen wartet der Dienst nach dem Versand bis zu 24 Stunden auf den Beleg. Fehlt einem gestoppten Agentenlauf der Beleg, ist eine Sicherung möglich, sofern kein Guthaben reserviert ist. Nach der Wiederherstellung bleibt der Lauf gestoppt und der Betrag im Budget reserviert, bis du den Beleg mit `reconcile-agent` abgleichst.

Ist das letzte Archiv beschädigt, behält der Dienst bei diesem Lauf alle älteren Stände. Prüfe den Schlüssel. Vor der Platzprüfung entfernt der Dienst Reste abgebrochener Exporte. Bei einem Datum in der Zukunft erhältst du einmal je Dateiname einen Hinweis. Prüfe die Uhrzeit und lege die Datei getrennt ab. Der Dienst lässt sie an beiden Orten unangetastet. Auch wenn das Datum erreicht ist, zählt sie nicht als Tagesstand. Die lokale Sicherung gilt schon vor der zweiten Kopie als geprüft. Fehlt am zweiten Ort Platz oder Zugriff, versucht der Dienst nur die Kopie erneut. Fehlte das Laufwerk beim Start, schließe es an und führe `start` erneut aus. Ein Fehler der Automatik hindert dich nicht am Start oder am Update. Für das Update brauchst du weiterhin eine eigene geprüfte Sicherung und einen gültigen Schlüssel.

Die Sicherung hilft bei Fehlern, beschädigten Daten und misslungenen Updates. Geht der ganze Rechner verloren, geht auch die lokale Sicherung verloren. Nutze dafür einen zweiten Ablageort auf einem anderen Gerät oder kopiere die Archive dorthin. Bewahre den Wiederherstellungsschlüssel getrennt auf. Wenn du die Installation entfernst, gehen auch die lokalen Sicherungen verloren. Du kannst weiterhin das ganze gestoppte System separat sichern.

Wähle einen Befehl, um alle Archive zu kopieren, einen zweiten Ort für künftige Sicherungen festzulegen, die Sicherung auszuschalten oder nur lokal wieder einzuschalten. Lege den privaten Zielordner vorher auf dem Rechner mit Docker an. Benutzer 1000 braucht Schreibzugriff. Das Laufwerk muss harte Verknüpfungen unterstützen. Beim Export werden gleiche Archive übersprungen. Bei gleichem Namen und anderem Inhalt bleibt die vorhandene Datei erhalten und der Export stoppt. Lass das zweite Laufwerk angeschlossen.

```sh
node dist/cf.mjs backup-export --home "$HOME/crawl/instance" --directory /mnt/usb/export
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance" --directory /mnt/usb/daily
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance" --disable
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance"
```

Bei fertigen Images setzt du `IMAGE` auf das Installationsbild und bindest den Zielordner direkt ein. Verwende denselben Installationsnamen wie bisher. Wähle einen der beiden Befehle.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v /mnt/usb/export:/copies "$IMAGE" backup-export --directory /copies
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v /mnt/usb/daily:/copies "$IMAGE" backup-auto --directory /copies
```

Der Dienst darf 768 MiB Arbeitsspeicher nutzen. Vor dem Entschlüsseln schätzt er die Archivgröße B anhand der letzten Sicherung. Fehlt sie oder ist sie unlesbar, gilt B = Größe aller Datenbanken D + Dateien der Oberfläche. Beim Aufbau großer Indizes können vorübergehend weitere Dateien entstehen. Die Reserve R ist der größte dieser drei Werte – 512 MiB, 10 % von D oder die geschätzte Größe des größten Index der Hauptdatenbank. Auf einem gemeinsamen Laufwerk brauchst du 2 × B + D + R, auf getrennten Laufwerken B für die Ablage und B + D + R für die Prüfung. Rechne zusätzlich mit 64 MiB je Laufwerk. Am zweiten Ort brauchst du die tatsächliche Archivgröße und 64 MiB Reserve. Der Dienst vergleicht für jede Tabelle die Zeilenzahl mit dem Stand zum Zeitpunkt der Sicherung.

Die lokale Entwicklungsversion prüft, ob `pg_dump` und `pg_restore` für PostgreSQL 18 vorhanden sind. Dann liegen die Sicherungen in `backups` neben `postgres` und der Schlüssel in `recovery/developer.key`. Sonst lautet der Zustand „In dieser Version nicht verfügbar“.

### Zusätzliche Sicherungen von Hand

Schütze die Installation und den getrennten Schlüssel im benachbarten Ordner `recovery`. Verwahre eine weitere Kopie des Schlüssels getrennt von den Archiven. Ein Snapshot schreibt ein verschlüsseltes Archiv und prüft es mit einer vorübergehenden Wiederherstellung.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs check-recovery --home "$HOME/crawl/instance"
```

- `backup` prüft die Quelle vor dem Export. Bei den manuellen Befehlen prüfen nur `snapshot` und `verify-backup` auch den eingespielten Stand.
- `check-recovery` meldet `clear`, wenn kein offener Vorgang eine Wiederherstellung sperrt. `blocked` nennt den ersten Grund und den nächsten Schritt. `unknown` bedeutet, dass der Nachweis fehlt oder widersprüchlich ist. Beide enden mit Code 2. Der Befehl liest nur.
- Ersetze ein mehr als 24 Stunden altes Archiv auch dann, wenn du es gerade geprüft hast.
- Beispiele für tägliche Sicherungen mit systemd liegen im Paket unter `templates/`. Bei signierten Installationen setzt du dort `CF_RELEASE_PUBLIC_KEY` und `CF_RELEASE_EVIDENCE`. Ändert das Update eines signierten Pakets Schema oder Protokoll, stelle den Zeitplan auf die installierte Version um. In einem Quellcode-Ordner bleibt `dist/cf.mjs` der richtige Pfad, auch nach Updates und bei mehreren Installationen.

### Fertige Images aktualisieren

Bevor der Installer die Arbeit anhält, prüft er den Platz für die Sicherung, die Wiederherstellungsprobe und den Umbau der Datenbank. Fehlt Platz, siehst du, wie viele MiB nötig und wie viele frei sind. Schaffe Platz und wiederhole denselben Befehl. Bewahre deine Sicherungen auf.

Bei großen Installationen können die Probe und das Update jeweils länger als sieben Minuten dauern. Lass den Installer geöffnet. Bricht die Verbindung ab, wiederhole denselben Befehl mit demselben Paket und Namen. Läuft die Arbeit noch, warte vor dem nächsten Versuch. Lass den Installer die Anwendung wieder starten. Die Suche und die Berichte können während der letzten Prüfungen langsamer sein. Warte vor dem nächsten Update auf die Abschlussmeldung.

Mit dem Installer von 0.0.6 kannst du 0.0.5 nicht aktualisieren. Nutze für beide Versionen einen neueren Installer, der deine Version unterstützt. Vergleiche die Prüfsumme der Datei mit `SHA256SUMS`. Prüfe die Herkunft mit `gh attestation verify linux.sh --repo crawlfoundry/crawlfoundry --signer-workflow crawlfoundry/crawlfoundry/.github/workflows/images.yml`. Setze für Windows oder macOS den Namen der EXE oder ZIP ein. Öffne die Datei nur, wenn beide Prüfungen gelingen.

Wähle unter Windows die laufende Installation und **Update prüfen**. Gib unter Linux und macOS den genauen Namen aus der Liste ein. Eine leere Eingabe führt zur Neuinstallation. Bestätige Sicherung und Neustart nur für den gewünschten Namen. Notiere den Dateinamen unter `updates/`. Wiederhole das Update nach einer Unterbrechung mit derselben Datei und demselben Namen. Fehlt die Auswahl, nutze den Befehl unten.

Schließe die Einrichtung ab, starte deine Installation und kläre offene Aufträge und Reservierungen. Bewahre das bisherige Paket auf und sichere den Wiederherstellungsschlüssel getrennt. Plane Zeit für einen Neustart ein. Wähle eine neuere Version, die deine Installation unterstützt. Du kannst Zwischenversionen überspringen. [Prüfe den Installer](#den-installer-prüfen) mit der **neuen** Adresse samt vollständiger Kennung ab `@sha256:…`. Setze `IMAGE` auf genau diese Adresse.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" update --name crawlfoundry --lang de
```

Heißt deine Installation anders, ersetze `crawlfoundry` durch ihren Namen. Lass sie laufen. Vor der Umstellung der Datenbank legt der Installer eine verschlüsselte Sicherung im Ordner `updates` deiner Installation ab und spielt sie getrennt zur Probe ein. Merke dir den angezeigten Dateinamen für den [Rückweg](recovery.md#zur-vorherigen-version-zurückkehren). Bewahre eine Kopie auf einem zweiten Gerät auf.

Halte Platz für die Sicherung, ihren entschlüsselten Inhalt und die Probekopie frei. Der Installer prüft die Größe deiner Daten und der fertigen Sicherung. Vollständige Sicherungen bleiben auch nach einem Fehlversuch in `updates`. Wenn du eine getrennte Kopie geprüft hast und nicht mehr zurückwechseln musst, kannst du ältere Sicherungen dort löschen. Behalte immer die Sicherung einer offenen Aktualisierung.

Der Installer nennt fehlende Dienste. Ohne Vorschläge (`suggestions`), GitHub (`github`) oder Seitenansicht (`renderer`) kann die Aktualisierung weiterlaufen. Das gilt auch für den Einkauf von SEO-Daten (`market`), wenn du weder Cloud noch den Verkauf über Connect betreibst. Bei einem Ausfall bleiben `start`, `providers` und `backup` nach dem Update verfügbar. Mit `start` versuchst du erneut, die Dienste zu starten.

Bei Code 0 ist die Aktualisierung abgeschlossen oder du hast diese Version schon. Ist die aktuelle Installation angehalten, ersetze im Befehl oben `update` durch `start`, behalte den Namen bei und lass `--lang de` weg. Wiederhole danach die Prüfung. Prüfe mit dem neuen Installer den `status` und lade offene Seiten neu.

Bei Code 1 prüfe die Fehlermeldung. Fehlt ein erforderlicher Dienst, starte ihn mit dem bisherigen Paket und wiederhole das Update. Bei Code 2 oder nach einer Unterbrechung wiederhole denselben Befehl mit demselben Paket und Namen. Der Installer verwendet die vorgemerkte Sicherung weiter. Starte die alte Anwendung nie mit der aktualisierten Datenbank.

Kehrt der Installer nach einem abgebrochenen Update zur bisherigen Version zurück, startet er den zuvor laufenden Sicherungsdienst wieder. Prüfe mit `status`, ob die Sicherung läuft.

### Aus dem Quellcode aktualisieren

Hast du Crawl Foundry mit `git clone` geholt, führe die folgenden Befehle im Ordner `crawlfoundry` aus. Falls Git dafür zwei Versionsverläufe zusammenführen müsste, bricht das Update vor dem Build ab. Nutzt du ein anderes Datenverzeichnis, ergänze `--home DIR`.

```sh
git pull --ff-only &&
  node deploy/start.mjs --update
```

Der zweite Befehl baut das neue Paket neben dem bisherigen. Dann legt er eine Sicherung an, spielt sie zur Probe ein und testet daran die Umstellung der Datenbank. Erst danach stellt er deine Installation um. Dabei pausiert Crawl Foundry einige Minuten. Daten, Einstellungen und Schlüssel bleiben erhalten.

- Schlägt die Probe fehl, läuft die bisherige Version mit unveränderten Daten weiter.
- Bricht das Update später ab, behebe die gemeldete Ursache und wiederhole denselben Befehl. Er macht mit demselben Paket und derselben Sicherung weiter.
- Die Sicherung liegt im Ordner `backups` neben der Installation. Der Befehl nennt ihren Pfad und das Paket, das zu ihr gehört. Mit beiden kannst du [zur vorherigen Version zurückkehren](recovery.md#zur-vorherigen-version-zurückkehren).
- Mehrere Installationen können sich einen Quellcode-Ordner teilen. In `dist` liegt eine Kopie des Pakets, das du zuletzt gebaut, gestartet oder aktualisiert hast. Ein Befehl über `dist/cf.mjs` findet das Paket der Installation, die du mit `--home` nennst, und läuft damit weiter.
- Der neue Stand muss den installierten Commit enthalten. Ein älterer Stand oder ein getrennter Zweig wird abgelehnt. Ohne Git gelingt ein Update nur, wenn der neue Quellcode eine höhere Version oder neue Datenbankschritte mitbringt.
- Das gebaute Paket gilt nur für diese Installation in genau diesem Zustand. Andere Installationen lehnen es ab.
- Das Update hält an, wenn du eine Dienstdatei selbst geändert hast, und nennt die Datei. Es hält auch an, wenn der neue Quellcode ein anderes PostgreSQL-Image mitbringt oder bei eingeschalteter Besucherzählung ein anderes Umami-Image. Dann ändert sich nichts, und die bisherige Version läuft weiter.
- `node deploy/start.mjs` ohne `--update` startet immer die installierte Version, auch nach `git pull`.

Alte Pakete, Docker-Images und Sicherungen bleiben liegen, bis du sie löschst. Ein Paket belegt etwa 25 MB in `.build/packages`. Sein Ordner heißt so, wie es `source.json` im Verzeichnis der Installation unter `build` angibt. Lösche nur Pakete, die weder eine Installation noch eine Sicherung braucht, die du behältst. Alte Images entfernt der folgende Befehl. Docker behält jedes Image, das eine laufende oder gestoppte Installation nutzt, und eine Wiederherstellung baut ein fehlendes aus ihrem Paket neu. Führe ihn nicht aus, solange ein Update unvollständig ist.

```sh
docker image prune --all --filter "label=org.crawlfoundry.source"
```

Installationen, die älter sind als dieser Befehl, haben sich weder ihren Commit noch ihre ursprünglichen Dateien gemerkt. Das erste Update holt das nach. Bis dahin gilt:

- Das Update braucht neue Datenbankschritte, eine höhere Version oder unveränderte Programme. Sonst belegt nichts, dass der Quellcode neuer ist, und die bisherige Version läuft weiter.
- Die ursprünglichen Dienstdateien nimmt es aus dem Paket, mit dem du installiert hast. Fehlt dieses Paket, wechsle auf den Commit deiner Installation und führe `corepack pnpm install --frozen-lockfile`, `corepack pnpm build` und `corepack pnpm package` aus. Kehre dann zum neuen Commit zurück und wiederhole das Update.
- Solange in `dist` ein so altes Paket liegt, finden seine Befehle das Paket einer anderen Installation nicht. Aktualisiere diese Installation zuerst, wenn sich mehrere den Ordner teilen.

### Ein signiertes Paket einspielen

Die erste stabile Version mit separat geprüftem Signaturschlüssel steht noch aus. Für eine Erstinstallation brauchst du ein eigenes, neu angelegtes Verzeichnis. Verwende den folgenden Update-Befehl nur mit einem ausdrücklich unterstützten Vorgänger. Er wandelt weder die Docker-Vorabversion noch einen Quellbau in die erste signierte Version um.

Wähle vor einem Update einen unbenutzten Archivpfad außerhalb der Installation und bewahre das bisherige Paket auf. Starte das Update mit dem neuen Controller.

Jedes Update ersetzt die mitgelieferten Dateien für die Grundinstallation und die eingeschalteten Dienste für öffentliche Prüfungen, JavaScript und getrennt laufende Agenten. Hast du eine dieser Dateien selbst geändert, hält das Update an. Prüfe dann deine Änderungen.

```sh
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

Für signierte Versionen gibt es den [Update-Kanal](update-policy.md). Er prüft ein Angebot vor der Installation und aktualisiert nie ohne deine Zustimmung. Wie du eine Sicherung zurückspielst, auf einen anderen Server umziehst oder nach einem Ausfall weitermachst, steht unter [Sicherung wiederherstellen](recovery.md). Ein fortlaufendes Protokoll für Zeitpunkte zwischen zwei Sicherungen beschreibt [Einen benannten Datenbankstand wiederherstellen](wal.md).
