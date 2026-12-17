# Websites mit JavaScript prüfen

[English](../renderer.md) · [Betrieb](betrieb.md) · [Netzwerkfreigabe](https-netz.md) · [Architektur](../adr/0006-rendering.md)

Standardmäßig prüft ein HTTPS-Audit das ausgelieferte HTML. Entstehen Titel, Überschriften oder Links erst im Browser, kannst du einen lokalen Chromium-Dienst ergänzen. Der Browser hat keinen Netzwerkzugang. Der vorhandene Abrufdienst lädt die freigegebenen Seiten und Skripte. Du brauchst kein externes Konto und zahlst keine Gebühr pro Seite. Berücksichtige beim Eigenbetrieb den Aufwand für CPU, Speicher, Datentransfer und Wartung.

## Dienst bauen und aktivieren

Verwende den Quellstand deiner installierten Version auf einem Linux-Host mit amd64 und Docker Compose. Du brauchst die im Projekt vorgegebenen Node- und pnpm-Versionen. Der Host muss unprivilegierte Benutzer-Namespaces für Chromium sowie das mitgelieferte Seccomp-Profil unterstützen. Plane zusätzlich zwei CPUs und 1 GiB RAM ein. Damit rendert der Dienst zwei Seiten gleichzeitig. Für größere Server siehe [Kapazität](#kapazität-fairness-und-mehrere-instanzen). Der Build benötigt Zugriff auf die Paketquellen und Debian-Spiegelserver. Im Betrieb wird nur das ausgewählte lokale Image verwendet.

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

Bevor der Dienst Anfragen annimmt, startet er die schlanke Headless-Shell von Chromium oder, falls sie scheitert, den vollständigen Browser und rendert damit ein eingebautes Offline-Dokument. Der Test führt ein Skript aus, verändert die Seite und misst das Layout. Es gelten die normale Größenbegrenzung und ein Zeitlimit von 15 Sekunden. Überschreitet der erste Versuch beim Kaltstart die Frist, prüft der Dienst dasselbe Offline-Dokument genau einmal in einem neuen Browserkontext. Beide Versuche laufen ohne Website-Zugriff. Besteht keiner der beiden Browser, beendet sich der Dienst. Der Start darf insgesamt 90 Sekunden dauern.

Für Auditseiten bleiben 15 Sekunden pro Seite. Die Wiederholung beim Start gilt ausschließlich für das Testdokument. Nach DOMContentLoaded gilt eine Seite als fertig, sobald ihr DOM 250 Millisekunden unverändert blieb und jede abgespielte Datei beantwortet ist. Eine Seite, die sich ständig ändert, etwa durch einen Ticker, liefert nach drei Sekunden ihren aktuellen Stand mit entsprechender Kennzeichnung statt eines Fehlers. Hängt ein Browseraufruf 18 Sekunden, beendet sich der Dienst innerhalb von fünf weiteren Sekunden. Docker kann ihn dann neu starten. Ein abgestürzter Reiter lässt nur seine eigene Seite scheitern. Ein abgestürzter Browser wird für die nächste Seite ersetzt.

## Ergebnis prüfen

Starte auf der freigegebenen Website ein öffentliches HTTPS-Audit, wähle JavaScript und bestätige den Umfang. Prüfe die Quellenangabe und eine Überschrift oder einen Link, den erst das Skript einfügt. Für den ursprünglichen Quelltext kannst du einen eigenen HTML-Lauf starten. Vergleiche nur gleichartige Messungen. Geplante Prüfungen, Importe, Vorschauen und isolierte Tests behalten ihre bisherigen Verfahren.

- Der Lauf erfasst bis zu zehn Seiten. Das Gesamtbudget beträgt 30 Sekunden plus 30 Sekunden je Seite. Für JavaScript stehen davon 25 Sekunden plus 30 Sekunden je Seite zur Verfügung, maximal 15 Sekunden je Seitenaufruf. Der Dienst rendert mehrere Seiten gleichzeitig. Jede Seite bekommt einen eigenen Browserkontext, der danach geschlossen wird. Cookies, Speicher und Caches erreichen so keine andere Seite und keinen anderen Lauf.
- Inline-Skripte und bis zu vier verschiedene Skriptpfade pro Seite können ausgeführt werden. Es gelten die Sicherheitsrichtlinie der Website und zusätzliche lokale Beschränkungen. Externe Skriptdateien müssen im ursprünglichen Dokument stehen, vom selben HTTPS-Ursprung stammen, als JavaScript ausgeliefert werden und auf `.js` oder `.mjs` enden. Abfrageparameter und Weiterleitungen sind ausgeschlossen. Mehrfach benötigte Dateien lädt der Worker nur einmal pro Auftrag und schickt sie nur einmal an den Dienst. Spätere Seiten verweisen per Inhalts-Hash darauf. Der Dienst hält sie nur für diesen Auftrag im Arbeitsspeicher. Pro Dokument, Skript und fertigem DOM gelten jeweils 512 KiB.
- Der Abrufdienst prüft Berechtigung, IP-Adresse, Anfragerate und Robots-Regeln. Chromium spielt nur die bereitgestellten Inhalte ab. Der Browser hat weder Zugangsdaten noch eine Netzwerkverbindung zur Anwendung, zur Datenbank oder zum Internet. Original-HTML, Skripte und gerendertes DOM werden nicht als Auditkopie gespeichert.
- Skripte anderer Hosts, zusätzliche API-Aufrufe, Frames, Service Worker und Downloads sind ausgeschlossen. Manche Webanwendungen lassen sich so nur teilweise prüfen. Änderungen nach einer ersten stabilen Phase können fehlen. Die Prüfung bewertet Inhalte. Sie misst weder die Darstellung noch die Ladegeschwindigkeit.

## Kapazität, Fairness und mehrere Instanzen

Der Dienst rendert `CF_RENDER_TABS` Seiten gleichzeitig in einem Browser. Ohne die Variable richtet sich die Zahl der Reiter nach dem Container: ein Reiter je CPU, ab drei CPUs bleibt eine frei, höchstens 16 Reiter und nur so viele, wie das Speicherlimit mit etwa 300 MB je Reiter plus 400 MB trägt. Gemessen mit abgespielten Seiten braucht ein Reiter 120 bis 260 MB, Browser und Dienst zusammen etwa 400 MB. Der Skriptspeicher jeder Seite ist auf 512 MB begrenzt (`CF_RENDER_TAB_HEAP_MB`).

| Server                                | `CF_RENDER_CPUS` | `CF_RENDER_MEMORY` | `CF_RENDER_PIDS` | `CF_RENDER_SHM` | Reiter |
| ------------------------------------- | ---------------- | ------------------ | ---------------- | --------------- | ------ |
| Kleiner eigener Server (Standard)     | 2                | 1g                 | 256              | 512m            | 2      |
| 8 Kerne, etwa 10 Crawls gleichzeitig  | 6                | 3g                 | 512              | 1g              | 6      |
| 16 Kerne, etwa 10 Crawls gleichzeitig | 12               | 5g                 | 768              | 2g              | 12     |

Setze die Variablen in der Umgebung des Installer-Aufrufs, der den Renderer aktiviert. Rechne mit 128 Prozessen plus 48 je Reiter.

Mehrere Aufträge teilen sich die Reiter fair. Jeder Auftrag hat eine eigene Warteschlange, und der Dienst nimmt die nächste Seite reihum aus den Aufträgen. Ein Auftrag mit 5.000 Seiten verzögert einen kleinen Auftrag so höchstens um eine Seite je Reiter. `CF_RENDER_TABS_PER_RUN` begrenzt die Reiter eines Auftrags. Eine volle Warteschlange (`CF_RENDER_QUEUE`, `CF_RENDER_QUEUE_PER_RUN`) oder eine Seite, die 30 Sekunden wartete, beantwortet der Dienst mit HTTP 429 und `Retry-After`. Über 90 % des Speicherlimits startet keine neue Seite, bis laufende Seiten fertig sind. Der Browser wird nach 500 Seiten (`CF_RENDER_RECYCLE_PAGES`) oder über 75 % des Speicherlimits ersetzt, sobald seine Seiten fertig sind. Ein Worker schickt bis zu vier Seiten eines Auftrags gleichzeitig (`CF_RENDER_PARALLEL`).

`GET /metrics` am Socket meldet Reiter, laufende und wartende Seiten, Aufträge, Seiten je Minute, gerenderte, gescheiterte und abgewiesene Seiten, Browser-Neustarts, Speicher und den Skript-Cache.

```sh
docker compose exec renderer node -e "require('node:http').get({socketPath:'/srv/crawl/render/render.sock',path:'/metrics'},r=>r.pipe(process.stdout))"
```

Mehrere Renderer-Instanzen können nebeneinander laufen. Gib jeder einen eigenen Dienst und ein eigenes Volume, binde jedes Volume schreibgeschützt in den Worker ein, etwa unter `/srv/crawl/render-2`, und trage die Sockets in `CF_RENDER_SOCKETS` ein (`/srv/crawl/render/render.sock,/srv/crawl/render-2/render.sock`). Ein Auftrag bleibt bei einer Instanz, damit seine Skripte dort im Cache bleiben. Eine ausgelastete Instanz gibt die Seite an die nächste weiter. Für einen zweiten Server läuft dort ein Worker mit eigenem Renderer. Der Renderer lauscht nie im Netzwerk. Der Installer legt weitere Instanzen noch nicht an.

## Bei Ausfällen oder zum Abschalten

Sind alle Reiter belegt, wartet die Seite in der Warteschlange des Dienstes. Ist sie voll, antwortet der Dienst mit einer Wartezeit und der Worker wartet bis zu zwei Minuten. Bleibt Chromium beschäftigt, fällt aus oder kann eine Seite nicht vollständig verarbeiten, nutzt der Worker innerhalb der verbleibenden Grenzen das ursprüngliche HTML. Der Bericht kennzeichnet das Teilergebnis. HTML und gerenderte Seiten werden nie zu einer Messung vermischt. Eine unerreichbare Startseite, ein Widerruf oder eine Robots-Sperre lassen sich über den Browser nicht umgehen. Bei einer nicht erreichbaren Website kannst du einen vorhandenen HTML-Export als eigenständige Quelle prüfen.

Docker prüft zuerst mit der Shell im Image, ob der lokale Socket existiert. Erst dann startet die Statusabfrage mit Node. Der Dienst ist bereit, wenn `/health` am Socket mit HTTP 204 antwortet. Das mitgelieferte Debian-Image enthält die benötigte Shell.

Prüfe bei Startproblemen oder einem gescheiterten Selbsttest die CPU-Auslastung während des Starts, das Image, den Arbeitsspeicher, die Benutzer-Namespaces und Seccomp. Lass Sandbox, lokalen Socket und Netzwerkisolierung aktiv. Behebe die Ursache auf dem Host und wiederhole die Aktivierung. Zum Abschalten genügen die folgenden Befehle.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Ändert sich bei einem unterstützten Update die Datei `renderer.yaml`, schalte den Renderer vor dem Update mit dem bisherigen Installer ab. Aktiviere ihn anschließend mit dem passenden Image für die neue Version.

Halte das bisherige Image für eine Rückkehr zur vorherigen Version bereit. Baue das Image für Chromium-Updates regelmäßig neu. Prüfe die neue ID vor dem Aufräumen. Sichere Images unabhängig von der Datenbank oder baue sie auf dem Ersatzhost neu. Eine wiederhergestellte Installation startet ohne Renderfreigabe. Schalte den Dienst nach der Freigabe der Installation erneut mit dem Befehl oben ein und prüfe Image-ID und Dienststatus. Das Datenbank-Backup enthält weder das Browser-Image noch temporäre Browserdaten.
