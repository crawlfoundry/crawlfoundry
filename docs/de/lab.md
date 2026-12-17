# Web Vitals in einem isolierten Lab-Dienst messen

[English](../lab.md) · [Betrieb](betrieb.md) · [Netzwerkfreigabe](https-netz.md) · [Architektur](../adr/0006-rendering.md)

Das Site Audit kann Core Web Vitals (FCP, LCP, TBT, CLS, TTI, Übertragungsgewicht und Diagnosen) optional auf einer Stichprobe von Seiten mit Chromium und DevTools-Drosselung (`mobile-slow4g-v1`) messen. Der Messbrowser läuft als eigener, optionaler Docker-Dienst (`apps/lab`) außerhalb des Workers. Er hat keinen Datenbankzugang, keine Nutzerzugänge und keine Verbindung zu den Netzen `state` oder `cache`.

## Bauen und aktivieren

Verwende den Quellstand deiner installierten Version auf einem Linux-Host mit amd64, Docker Compose, Node 24, funktionierenden unprivilegierten Benutzer-Namespaces für Chromium sowie dem mitgelieferten Profil `renderer.seccomp`. Plane je Lab-Instanz mindestens einen dedizierten CPU-Kern und 1,5 GiB RAM ein, damit Messungen sich nicht gegenseitig ausbremsen.

1. Baue das Bündel und das Docker-Image des Lab-Dienstes aus dem Hauptverzeichnis des Repositorys:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @crawlfoundry/lab build
docker build --pull --no-cache -t crawl-foundry-lab:local apps/lab/dist
image=$(docker image inspect --format '{{.Id}}' crawl-foundry-lab:local)
```

2. Erzeuge ein gemeinsames Dienstgeheimnis mit mindestens 32 druckbaren ASCII-Zeichen ohne Leerzeichen (etwa `openssl rand -base64 32`) und lege `deploy/templates/lab.yaml` neben `compose.yaml` und `renderer.seccomp`.
3. Setze die Umgebungsvariablen für Compose:

- `CF_LAB_IMAGE`: vollständige lokale Image-ID (`sha256:…`)
- `CF_LAB_SECRET`: gemeinsames Geheimnis für `lab` und `worker`
- `CF_LAB_REPLICAS`: `0` (aus), `1` oder mehrere Replikas
- `CF_LAB_URLS`: kommagetrennte Basis-URLs im Netz `lab-control`, ein Eintrag je Instanz. Bei einer Replika genügt `http://lab:8090`. Bei mehreren Replikas jeden Container mit seinem Compose-Namen eintragen (etwa `http://crawlfoundry-lab-1:8090,http://crawlfoundry-lab-2:8090`). Ein gemeinsamer Name zählt als eine Instanz, ein Lauf misst dann nur eine Seite zur Zeit.

Bevor der Dienst den HTTP-Port öffnet, prüft er den Start von Chromium und die CDP-Pipe offline (`Browser.getVersion` und ein frischer Browserkontext). Scheitert die Prüfung, beendet sich der Dienst innerhalb von 90 Sekunden.

## Mobil- und Desktop-Profil

Jede Seite wird zuerst mit dem mobilen Profil `mobile-slow4g-v1` gemessen. Solange das Lab-Budget des Laufs reicht, misst das Lab danach das Desktop-Profil `desktop-dense4g-v1` (1350 × 940, keine CPU-Drosselung, 40 ms Latenz, 10 Mbit/s). Wird das Budget knapp, entfällt zuerst Desktop. Der Lauf speichert den Desktop-Zustand als `measured`, `partial`, `budget` oder `none`, und die Performance-Ansicht nennt ihn, wenn der Ansicht **Desktop** Werte fehlen. Ein Lauf, der Lab-Ergebnisse eines früheren Laufs wiederverwendet, übernimmt keine Desktop-Werte.

## Skalierung, Warteschlange und Ausfälle

- **Null Instanzen (`CF_LAB_URLS` leer):** Das Labor bleibt ausgeschaltet. Crawls laufen normal durch, und die Leistungsansicht zeigt wie bisher an, dass Labormessungen in dieser Installation nicht verfügbar sind. Lass `CF_LAB_URLS` leer, solange `CF_LAB_REPLICAS=0` gilt, sonst wird jede Stichprobenseite als nicht gemessen gespeichert.
- **Eine oder mehrere Instanzen:** Der Worker verteilt Seitenmessungen reihum auf alle Einträge in `CF_LAB_URLS`. Jede Instanz misst strikt **eine Seite nach der anderen** (`slots: 1`), damit parallele Messungen keine Web Vitals verfälschen. Skalierung erfolgt ausschließlich über weitere Instanzen oder Replikas (ideal mit eigener CPU-Zuteilung).
- **Warteschlange und Überlast:** Jede Instanz führt eine begrenzte Warteschlange (`CF_LAB_QUEUE`, Standard `4`, Wartezeit `CF_LAB_QUEUE_WAIT_MS`, Standard `30000` ms). Bei voller Warteschlange oder abgelaufener Wartezeit antwortet sie mit HTTP `429` und `Retry-After`. Der Worker-Client weicht sofort auf die nächste gesunde Instanz aus oder wartet bis zu zwei Minuten gemäß dem kürzesten `Retry-After`.
- **Ausfalltoleranz:** Fällt eine Instanz aus oder ist nicht erreichbar, überspringt der Worker sie für eine kurze Abklingzeit und nutzt die übrigen Instanzen. Sind alle Instanzen ausgefallen, bleiben die betroffenen Seiten ungemessen und der Crawl-Bericht bleibt gültig.
- **Zustand und Metriken:** `GET /health` liefert HTTP `204` im gesunden Zustand (sonst `503`). `GET /metrics` (mit `Authorization: Bearer <CF_LAB_SECRET>`) liefert `slots`, `active`, `queued`, `measured`, `failed`, `rejected`, `perMinute`, `restarts`, `browserPages`, `memoryBytes` und `memoryLimitBytes`.

## Sicherheitsgrenzen

Alle bestehenden Zielprüfungen bleiben unverändert streng im Lab-Dienst erhalten:

- **Eingabevertrag:** `POST /measure` verlangt `Authorization: Bearer <CF_LAB_SECRET>` (Prüfung in konstanter Zeit mit `timingSafeEqual`) und akzeptiert ausschließlich `PublicHttpsOrigin` und `CrawlPath` (`packages/contracts/src/lab.ts`). Arbeitsbereichs-, Organisations-, Auftrags- oder Datenbankkennungen überqueren die Grenze nie.
- **DNS-Prüfung und IP-Pinning:** Vor jeder Messung löst der Dienst den Hostnamen auf (über System-DNS oder `CF_LAB_DNS`) und prüft jede Antwort mit `selectPublicAddress` (`apps/lab/src/targets.ts`). Private, Loopback-, Link-Local-, Metadaten-, reservierte, reine IPv6- und `CF_LAB_OWN_IPS`-Adressen sowie gemischte öffentliche und private DNS-Antworten werden sofort abgelehnt. Chromium startet mit `--host-resolver-rules=MAP <host> <ip>, MAP * ~NOTFOUND`, `--no-proxy-server`, deaktiviertem DNS-over-HTTPS und deaktiviertem Non-Proxied-WebRTC-UDP und wird bei Host- oder IP-Wechsel sowie nach `CF_LAB_RECYCLE_PAGES` Seiten (Standard `25`) neu gestartet.
- **Kontext-Isolation und Anfrageprüfung:** Jede Seite nutzt einen frischen Inkognito-Kontext ohne Cache und ohne Service Worker. `Fetch.requestPaused` lässt ausschließlich `https:`-Anfragen an exakt den geprüften `url.host` durch und blockiert alle anderen Anfragen mit `BlockedByClient`. `WebSocket`, `WebTransport` und `RTCPeerConnection` sind im Seitenskript gesperrt.
- **Netzwerktrennung:** `deploy/templates/lab.yaml` verbindet `lab` nur mit dem internen Netz `lab-control` und `crawl-egress` (`enable_ipv6: false`), niemals mit `state`, `cache`, `frontend` oder dem `bridge`-Socket. Ergänze auf dem Host eine Firewall für `crawl-egress`, die private, Link-Local-, Metadaten- und eigene Installationsadressen verwirft.

## Lokale Entwicklung

Starte `corepack pnpm dev:local` weiterhin mit `CF_LAB_BROWSER=1` (oder einem Pfad zu Chromium). `tools/developer.ts` startet automatisch eine lokale Instanz von `apps/lab` auf `127.0.0.1` mit freiem Port und zufälligem Geheimnis und übergibt `CF_LAB_URLS` sowie `CF_LAB_SECRET` an den Worker.
