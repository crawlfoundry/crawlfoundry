# Websites prüfen, die ihre Inhalte mit JavaScript aufbauen

Ein Crawl liest das ursprüngliche HTML. Erzeugt eine Website Titel, Überschriften oder Links erst im Browser, kann der Betreiber einen lokalen Chromium-Dienst ergänzen. Crawls vergleichen dann das Original mit der gerenderten Seite. Der Dienst hat keine Netzverbindung. Der Abrufdienst liefert Seiten und Skripte, Chromium spielt sie nur ab. Es gibt kein externes Konto und keinen Preis je Seite, nur die Last auf deinem eigenen Server.

Derselbe Dienst druckt Kundenberichte als PDF. Jeder Bericht bekommt einen eigenen Browser, der keine Netzverbindung hat, keine Skripte ausführt und danach schließt. Während des Drucks rendert der Dienst eine Seite weniger gleichzeitig. Ohne den Dienst gibt es Berichte als HTML, CSV, Excel und JSON.

Sieh zuerst unter **System → Dienste** nach. Die [Installationsanleitung](installation.md#javascript-darstellung) erklärt, wann der Dienst automatisch startet. Die folgenden Schritte brauchst du, wenn deiner Version der Browser fehlt oder du ihn selbst bauen möchtest.

## Bauen und einschalten

Du brauchst den Quellcode deiner installierten Version, einen Linux-x64-Rechner mit Docker Compose und funktionierende User-Namespaces ohne Root-Rechte für Chromium. Reserviere zwei CPUs und 1 GiB Arbeitsspeicher zusätzlich zur Grundinstallation. Der Dienst rendert dann zwei Seiten gleichzeitig. Der Installer verwendet immer diese Größe.

1. [Schalte Crawls ein](installation.md#öffentliche-websites-crawlen) und prüfe zuerst einen normalen Crawl. Wähle ein Wartungsfenster, denn beim Umschalten werden die Container für Worker und Anwendung neu erstellt.
2. Baue das Image im Stammverzeichnis des Repositorys und schalte genau seine ID ein.

```sh
node deploy/start.mjs --check &&
  node deploy/start.mjs --build &&
  image=$(docker build --quiet --pull --no-cache apps/renderer/dist) &&
  node dist/cf.mjs renderer --home "$HOME/crawl/instance" --image "$image" &&
  node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Unter `renderer` müssen die erwartete Image-ID und `ready: true` stehen. Verwende nur Images, die du selbst gebaut und geprüft hast. Bevor der Dienst Aufträge annimmt, rendert er eine eingebaute Testseite. Schafft Chromium das nicht innerhalb von 90 Sekunden, beendet er sich.

## Festlegen, was gerendert wird

Öffne **Crawler** in den Einstellungen der Website, sobald der Dienst läuft. Wähle bei **JavaScript** den Knopf **Ändern**. Die Wahl gilt für neue Crawls.

- **Automatisch** gruppiert Seiten nach Adressmuster und Aufbau und rendert drei Seiten jeder Gruppe. Weicht eine davon deutlich ab, wird die ganze Gruppe gerendert. Seiten, die erkennbar erst im Browser entstehen, werden sofort gerendert. Etwa 5 % der übrigen Seiten dienen als Kontrollstichprobe.
- **Auf allen Seiten** rendert jede Seite bis zum Seitenlimit.
- **Aus** belässt es beim ursprünglichen HTML.

Der Bericht behält die ursprünglichen Werte und ergänzt nur Abweichungen, dazu den Grund für das Rendern. Ein Crawl rendert höchstens 50 Minuten. Danach behalten die übrigen Seiten ihr HTML-Ergebnis. Die automatische Auswahl kann einzelne geänderte Seiten übersehen. Wähle **Auf allen Seiten**, wenn es auf jede Seite ankommt.

Eine [mit Inhabernachweis freigegebene Prüfung](public-https.md#eine-eigene-website-freigeben) kann bis zu 50 Seiten rendern.

## Grenzen

- Je Seite: HTML und Ergebnis jeweils bis 512 KiB, bis zu 48 Skripte derselben Website, 2 MiB je Skript und 8 MiB insgesamt, 15 Sekunden.
- Skripte anderer Hosts, Tracking, zusätzliche API-Aufrufe, Frames, Service Worker und Downloads laufen nicht. Ein blockiertes oder fehlerhaftes Skript erscheint als Befund und die Seite behält den erreichten Stand. Manche Webanwendungen lassen sich deshalb nur teilweise prüfen.
- Eine Seite gilt als fertig, wenn sie sich eine Viertelsekunde lang nicht verändert hat. Nach drei Sekunden übernimmt der Dienst den aktuellen Stand und kennzeichnet ihn.
- Jede Seite bekommt einen eigenen Browserkontext. Cookies und Speicher erreichen keine andere Seite. Die gerenderte Seite wird nicht gespeichert.
- Der Renderer prüft Inhalte. Er misst weder Darstellung noch Ladegeschwindigkeit.

Mehrere Crawls teilen sich den Dienst gerecht. Ein kleiner Crawl wartet nie, bis ein großer fertig ist.

## Mobil und Desktop

Der Renderer verwendet ein mobiles Fenster von 412 × 823 Pixeln. Kann sich die Desktop-Version einer Seite unterscheiden, rendert er sie zusätzlich in 1350 × 940 Pixeln. Der Bericht wechselt zwischen **Mobil** und **Desktop**.

## Core Web Vitals messen

Der Messdienst prüft die Ladezeit ausgewählter Seiten. Er bleibt aus, bis du ihn einschaltest. Starte zuerst die Installation. Du brauchst Docker mit Linux amd64, nftables, einen freien Prozessorkern und 1,5 GiB freien Arbeitsspeicher. Prüfe bei Docker Desktop auch, wie viel Leistung und Speicher du Docker zugeteilt hast.

Nutze den geprüften Installer deiner Version. Setze `IMAGE` auf seine vollständige Adresse mit Prüfsumme und verwende den Namen deiner Installation.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" lab --name crawlfoundry --enable
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name crawlfoundry
```

Der Installer lädt die passende Fassung, erzeugt einen zufälligen Schlüssel und verbindet den Messdienst. Prüfe, ob `lab` und `lab-firewall` bereit sind. Nur der Hilfsdienst leitet Namensanfragen an Docker weiter. Der Browser erreicht weder Port 53 noch private Netze oder Metadatenadressen. Sperre in der Firewall des Rechners zusätzlich die öffentlichen Adressen deiner Installation für `lab-crawl-egress`. Nach einem Neustart wartet der Browser auf die Firewall. Lass die Schutzregeln eingeschaltet.

Jede Instanz misst immer nur eine Seite. Fällt der Dienst aus, ist die Messung nicht verfügbar. Crawls, Start, Updates und Sicherungen bleiben möglich. Prüfe `status`, behebe die Ursache und wiederhole `start`. Updates erneuern den mitgelieferten Messdienst. Vor einem Update ohne Internet lädst du die passende Fassung vorab.

Für eine eigene Fassung nutze `corepack pnpm --filter @crawlfoundry/lab build` und `docker build --quiet apps/lab/dist`. Gib bei `node dist/cf.mjs lab --home "$HOME/crawl/instance" --image sha256:…` die vollständige geprüfte Kennung an. Updates behalten deine Wahl bei. Baue die Fassung regelmäßig neu, damit du Sicherheitskorrekturen für Chromium erhältst.

Ersetze `--enable` oder `--image sha256:…` durch `--disable`, um beide Container zu stoppen und den Schlüssel und die Vorlagen des Messdienstes zu entfernen. Nach einer Wiederherstellung ist der Dienst aus. Schalte ihn bei Bedarf wieder ein.

## Fehler beheben oder den Dienst abschalten

Startet der Dienst nicht, prüfe Prozessorlast, Arbeitsspeicher, Image, User-Namespaces und seccomp. Lass Sandbox und Netztrennung bestehen. Docker startet den Browser automatisch neu, solange er nicht angehalten wurde. Behebe nach drei gescheiterten Starts die Ursache und versuche es mit `node dist/cf.mjs start --home DIR` erneut. Mit `status` siehst du, ob er gerade läuft. Scheitert das Rendern während eines Crawls, verwendet der Bericht das ursprüngliche HTML und kennzeichnet das Ergebnis als unvollständig.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Updates behalten dein selbst gewähltes Abbild bei. Baue das Image regelmäßig neu, um Sicherheitskorrekturen für Chromium zu erhalten, und bewahre die vorige Image-ID für eine Rückkehr auf. Sicherungen der Datenbank enthalten das Image nicht. Eine wiederhergestellte Installation startet ohne Rendering.
