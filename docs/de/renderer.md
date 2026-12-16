# Websites mit JavaScript prüfen

[English](../renderer.md) · [Betrieb](betrieb.md) · [Netzwerkfreigabe](https-netz.md) · [Architektur](../adr/0006-rendering.md)

Standardmäßig prüft ein HTTPS-Audit das ausgelieferte HTML. Entstehen Titel, Überschriften oder Links erst im Browser, kannst du einen lokalen Chromium-Dienst ergänzen. Der Browser hat keinen Netzwerkzugang. Der vorhandene Abrufdienst lädt die freigegebenen Seiten und Skripte. Du brauchst kein externes Konto und zahlst keine Gebühr pro Seite. Berücksichtige beim Eigenbetrieb den Aufwand für CPU, Speicher, Datentransfer und Wartung.

## Dienst bauen und aktivieren

Verwende den Quellstand deiner installierten Version auf einem Linux-Host mit amd64 und Docker Compose. Du brauchst die im Projekt vorgegebenen Node- und pnpm-Versionen. Der Host muss unprivilegierte Benutzer-Namespaces für Chromium sowie das mitgelieferte Seccomp-Profil unterstützen. Plane zusätzlich eine CPU und 1 GiB RAM ein. Der Build benötigt Zugriff auf die Paketquellen und Debian-Spiegelserver. Im Betrieb wird nur das ausgewählte lokale Image verwendet.

1. Richte die [öffentliche HTTPS-Freigabe](https-freigabe.md) ein und prüfe zuerst einen normalen HTML-Lauf. Lass die Installation laufen. Wähle zum Umschalten einen Zeitpunkt zwischen zwei Aufträgen, da die Container für Worker und Anwendung neu erstellt werden.
2. Führe die Befehle im Hauptverzeichnis des Projekts aus. Der Build erstellt den Installer, den Browseradapter und eine Dockerfile mit festgelegtem Node-Basisimage. Beim Image-Bau bezieht Chromium die aktuellen Sicherheitsupdates aus Debian.
3. Aktiviere das Image mit seiner vollständigen lokalen ID. Passe den Pfad an deine vorhandene Installation an.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
corepack pnpm package:renderer
docker build --pull --no-cache -t crawl-foundry-renderer:local apps/renderer/dist
image=$(docker image inspect --format '{{.Id}}' crawl-foundry-renderer:local)
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --image "$image"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Prüfe unter `renderer`, ob die erwartete Image-ID und `ready: true` erscheinen. Verwende nur selbst erstellte und geprüfte Images. Die ID kennzeichnet den Inhalt. Sie belegt keine Herkunft.

Bevor der Dienst Anfragen annimmt, rendert er ein eingebautes Offline-Dokument. Der Test führt ein Skript aus, verändert die Seite und misst das Layout. Es gelten die normale Größenbegrenzung und ein Zeitlimit von 15 Sekunden. Überschreitet der erste Versuch beim Kaltstart die Frist, prüft der Dienst dasselbe Offline-Dokument genau einmal in einem neuen Browserkontext. Beide Versuche laufen ohne Website-Zugriff. Bei jedem anderen Fehler oder einem zweiten Zeitablauf beendet sich der Dienst. Der Start darf insgesamt 55 Sekunden dauern.

Für Auditseiten bleiben 15 Sekunden pro Seite. Die Wiederholung beim Start gilt ausschließlich für das Testdokument. Reagiert der Browser bei einem Auftrag nach 18 Sekunden noch nicht, beendet sich der Dienst innerhalb von fünf weiteren Sekunden. Docker kann ihn dann neu starten.

## Ergebnis prüfen

Starte auf der freigegebenen Website ein öffentliches HTTPS-Audit, wähle JavaScript und bestätige den Umfang. Prüfe die Quellenangabe und eine Überschrift oder einen Link, den erst das Skript einfügt. Für den ursprünglichen Quelltext kannst du einen eigenen HTML-Lauf starten. Vergleiche nur gleichartige Messungen. Geplante Prüfungen, Importe, Vorschauen und isolierte Tests behalten ihre bisherigen Verfahren.

- Der Lauf erfasst bis zu zehn Seiten. Das Gesamtbudget beträgt 30 Sekunden plus 30 Sekunden je Seite. Für JavaScript stehen davon 25 Sekunden plus 30 Sekunden je Seite zur Verfügung, maximal 15 Sekunden je Seitenaufruf. Chromium bearbeitet jeweils eine Seite mit frischem Browserkontext.
- Inline-Skripte und bis zu vier verschiedene Skriptpfade pro Seite können ausgeführt werden. Es gelten die Sicherheitsrichtlinie der Website und zusätzliche lokale Beschränkungen. Externe Skriptdateien müssen im ursprünglichen Dokument stehen, vom selben HTTPS-Ursprung stammen, als JavaScript ausgeliefert werden und auf `.js` oder `.mjs` enden. Abfrageparameter und Weiterleitungen sind ausgeschlossen. Mehrfach benötigte Dateien lädt der Worker nur einmal pro Auftrag. Pro Dokument, Skript und fertigem DOM gelten jeweils 512 KiB.
- Der Abrufdienst prüft Berechtigung, IP-Adresse, Anfragerate und Robots-Regeln. Chromium spielt nur die bereitgestellten Inhalte ab. Der Browser hat weder Zugangsdaten noch eine Netzwerkverbindung zur Anwendung, zur Datenbank oder zum Internet. Original-HTML, Skripte und gerendertes DOM werden nicht als Auditkopie gespeichert.
- Skripte anderer Hosts, zusätzliche API-Aufrufe, Frames, Service Worker und Downloads sind ausgeschlossen. Manche Webanwendungen lassen sich so nur teilweise prüfen. Änderungen nach einer ersten stabilen Phase können fehlen. Die Prüfung bewertet Inhalte. Sie misst weder die Darstellung noch die Ladegeschwindigkeit.

## Bei Ausfällen oder zum Abschalten

Ist Chromium beschäftigt, fällt aus oder kann eine Seite nicht vollständig verarbeiten, nutzt der Worker innerhalb der verbleibenden Grenzen das ursprüngliche HTML. Der Bericht kennzeichnet das Teilergebnis. HTML und gerenderte Seiten werden nie zu einer Messung vermischt. Eine unerreichbare Startseite, ein Widerruf oder eine Robots-Sperre lassen sich über den Browser nicht umgehen. Bei einer nicht erreichbaren Website kannst du einen vorhandenen HTML-Export als eigenständige Quelle prüfen.

Docker prüft zuerst mit der Shell im Image, ob der lokale Socket existiert. Erst dann startet die Statusabfrage mit Node. Der Dienst ist bereit, wenn `/health` am Socket mit HTTP 204 antwortet. Das mitgelieferte Debian-Image enthält die benötigte Shell.

Prüfe bei Startproblemen oder einem gescheiterten Selbsttest die CPU-Auslastung während des Starts, das Image, den Arbeitsspeicher, die Benutzer-Namespaces und Seccomp. Lass Sandbox, lokalen Socket und Netzwerkisolierung aktiv. Behebe die Ursache auf dem Host und wiederhole die Aktivierung. Zum Abschalten genügen die folgenden Befehle.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Ändert sich bei einem unterstützten Update die Datei `renderer.yaml`, schalte den Renderer vor dem Update mit dem bisherigen Installer ab. Aktiviere ihn anschließend mit dem passenden Image für die neue Version.

Halte das bisherige Image für eine Rückkehr zur vorherigen Version bereit. Baue das Image für Chromium-Updates regelmäßig neu. Prüfe die neue ID vor dem Aufräumen. Sichere Images unabhängig von der Datenbank oder baue sie auf dem Ersatzhost neu. Eine wiederhergestellte Installation startet ohne Renderfreigabe. Schalte den Dienst nach der Freigabe der Installation erneut mit dem Befehl oben ein und prüfe Image-ID und Dienststatus. Das Datenbank-Backup enthält weder das Browser-Image noch temporäre Browserdaten.
