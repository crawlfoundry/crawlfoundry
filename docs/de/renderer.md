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

- Der Lauf erfasst bis zu 50 Seiten. Das Gesamtbudget beträgt 30 Sekunden plus 30 Sekunden je Seite. Für JavaScript stehen davon 25 Sekunden plus 30 Sekunden je Seite zur Verfügung, maximal 15 Sekunden je Seitenaufruf. Der Dienst rendert mehrere Seiten gleichzeitig. Jede Seite bekommt einen eigenen Browserkontext, der danach geschlossen wird. Cookies, Speicher und Caches erreichen so keine andere Seite und keinen anderen Lauf.
- Inline-Skripte und bis zu 48 verschiedene Skriptpfade derselben Website pro Seite können ausgeführt werden. Es gelten die Sicherheitsrichtlinie der Website und zusätzliche lokale Beschränkungen. Skriptdateien werden als JavaScript ausgeliefert und enden auf `.js` oder `.mjs`. Abfrageparameter wie `?v=7` sind erlaubt. Teile, die eine Seite erst zur Laufzeit nachlädt, holt der Abrufdienst nach und die Seite wird damit noch einmal gerendert. Weiterleitungen sind ausgeschlossen. Mehrfach benötigte Dateien lädt der Worker nur einmal pro Auftrag und schickt sie nur einmal an den Dienst. Spätere Seiten verweisen per Inhalts-Hash darauf. Der Dienst hält sie nur für diesen Auftrag im Arbeitsspeicher. Pro Dokument und fertigem DOM gelten jeweils 512 KiB, pro Skript 2 MiB und für alle Skripte einer Seite 8 MiB.
- Der Abrufdienst prüft Berechtigung, IP-Adresse, Anfragerate und Robots-Regeln. Chromium spielt nur die bereitgestellten Inhalte ab. Der Browser hat weder Zugangsdaten noch eine Netzwerkverbindung zur Anwendung, zur Datenbank oder zum Internet. Original-HTML, Skripte und gerendertes DOM werden nicht als Auditkopie gespeichert.
- Skripte anderer Hosts, Tracking- und Werbehosts, zusätzliche API-Aufrufe, Frames, Service Worker und Downloads sind ausgeschlossen. Ein blockiertes oder fehlerhaftes Skript lässt die Seite nicht mehr scheitern. Es erscheint als Befund (`render_resource_blocked`, `render_script_error`) und die Seite behält das erreichte DOM. Manche Webanwendungen lassen sich so nur teilweise prüfen. Änderungen nach einer ersten stabilen Phase können fehlen. Die Prüfung bewertet Inhalte. Sie misst weder die Darstellung noch die Ladegeschwindigkeit.

## Rendern im Website-Crawl

Ein bestätigter öffentlicher HTML-Crawl kann beim Crawlen Seiten rendern. Ist der Dienst aktiv, bietet der Crawl-Dialog drei Möglichkeiten.

- **Automatisch je Vorlage** (Standard): Der Worker gruppiert Seiten nach Pfadmuster und nach einem Strukturabdruck des Roh-HTML. Von jeder Vorlage rendert er drei Seiten und vergleicht Titel, Robots, Canonical, H1, Text, Links und strukturierte Daten. Weicht eine Stichprobe deutlich ab, werden alle Seiten der Vorlage im Budget gerendert. Seiten, die erkennbar erst im Browser entstehen, etwa mit leerem App-Container oder Noscript-Hinweis, werden sofort gerendert. Etwa 5 % der übrigen Seiten rendert er als feste Kontrollstichprobe.
- **Alle Seiten**: Jede Seite wird gerendert, bis zum Seitenlimit des Crawls.
- **Aus**: Der Crawl bleibt reines HTML.

Jede Seite behält ihre Roh-HTML-Daten. Gespeichert werden nur abweichende gerenderte Werte, der Grund fürs Rendern und Diagnosen. Die Laufübersicht zeigt jede Vorlage mit Entscheidung und Begründung. Regelsatz 11 bringt fünf Befunde: `rendered_content_delta`, `rendered_metadata_delta`, `rendered_links_delta`, `render_script_error` und `render_resource_blocked`. Sie werden nur mit Läufen ab Regelsatz 11 verglichen.

Ein Lauf rendert höchstens `CF_RENDER_PARALLEL` Seiten gleichzeitig (Standard 4) und höchstens `CF_RENDER_RUN_MINUTES` Minuten lang (Standard 50). Spät erkannte Vorlagen werden nach dem Crawl im selben Budget nachgerendert. Ist der Dienst ausgelastet, halbiert der Lauf seine Breite und wartet auf `Retry-After`. Endet das Budget, steht in der Übersicht **Teilweise gerendert** und die übrigen Seiten behalten ihr HTML-Ergebnis. Ein nach einem Neustart fortgesetzter Lauf rendert die Seiten nicht, die er aus seinem Journal übernimmt.

Gemessen auf einem Entwicklerrechner mit vier Tabs und den gespeicherten Korpora von crawlfoundry.com (57 Seiten) und matthiasramahi.de (60 Seiten): Beim Rendern aller Seiten schaffte der Dienst 275 bis 500 Seiten pro Minute ohne Fehlschlag. Mit den bisherigen Skriptregeln scheiterten 17,5 % und 100 %. Im automatischen Modus wurden 33 und 27 Seiten gerendert. Bei eingebauten Abweichungen in einer Vorlage verpasste er 1 von 19 geänderten Seiten, bei einzelnen geänderten Seiten verteilt über Vorlagen 3 von 6.

## Mobil und Desktop

Seit Regelsatz 13 fragt jeder Crawl seine Seiten als mobiler Browser ab, so wie Google sie indexiert. Der User-Agent ist eine Android-Chrome-Kennung mit dem Zusatz `(compatible; CrawlFoundry/0.1; +mailto:<Kontakt>)`. Er gibt sich nie als Googlebot aus. Vor Regelsatz 13 sendete der Crawler nur `CrawlFoundry/0.1 (+mailto:<Kontakt>)`. Der Renderer nutzt standardmäßig einen mobilen Viewport von 412 × 823 Pixeln und für Desktop-Aufträge 1350 × 940.

Ein bestätigter öffentlicher HTML-Crawl holt die Desktop-Fassung nur dort, wo sie abweichen kann: bei Seiten mit `Vary: User-Agent`, bei einer mobilen Anfrage, die auf einen anderen Host weiterleitet (eigene Mobil-Website), und als Stichproben je Vorlage mit demselben Planer wie beim Rendern (drei Stichproben, eine abweichende holt die ganze Vorlage, dazu eine Kontrollstichprobe). Stimmen zweimal acht Seiten überein und weicht keine ab oder sendet `Vary: User-Agent`, gelten weitere Vorlagen als gleich und nur die Kontrollstichprobe prüft sie. Seiten ohne Abweichung speichern keine Desktop-Werte, die mobilen Werte gelten für beide. Eine abweichende Seite speichert nur die abweichenden Desktop-Werte, der Lauf eine Zusammenfassung je Vorlage. Das Site Audit wechselt im Kopf zwischen **Mobil** und **Desktop**, die Adresse trägt `?device=desktop`.

Gemessen mit 200 Seiten: crawlfoundry.com brauchte 25 zusätzliche Anfragen zu 202 (+12 %) und 14,6 statt 13,5 Sekunden, matthiasramahi.de (138 Seiten) 17 zusätzliche Anfragen zu 166 (+10 %) ohne messbare Mehrzeit. Keine der beiden Websites wich ab.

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
