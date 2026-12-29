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

**Neuer Crawl** zeigt **JavaScript rendern**, sobald der Dienst läuft.

- **Automatisch je Vorlage** gruppiert Seiten nach Adressmuster und Aufbau und rendert drei Seiten jeder Gruppe. Weicht eine davon deutlich ab, wird die ganze Gruppe gerendert. Seiten, die erkennbar erst im Browser entstehen, werden sofort gerendert. Etwa 5 % der übrigen Seiten dienen als Kontrollstichprobe.
- **Alle Seiten** rendert jede Seite bis zum Seitenlimit.
- **Aus** belässt es beim ursprünglichen HTML.

Der Bericht behält die ursprünglichen Werte und ergänzt nur Abweichungen, dazu den Grund für das Rendern. Ein Crawl rendert höchstens 50 Minuten. Danach behalten die übrigen Seiten ihr HTML-Ergebnis. Die automatische Auswahl kann einzelne geänderte Seiten übersehen. Wähle **Alle Seiten**, wenn es auf jede Seite ankommt.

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

Der Messdienst ermittelt Core Web Vitals an einer Stichprobe von Seiten mit gedrosseltem Netz und Prozessor. Er ist ein eigener Container mit eigenem Image. Der Installer hat dafür noch keinen Befehl. Wenn du die Compose-Dateien selbst pflegst, verwende die Vorlage `templates/lab.yaml` aus dem Paket.

1. Baue das Image mit `corepack pnpm --filter @crawlfoundry/lab build` und `docker build --pull -t crawl-foundry-lab:local apps/lab/dist`. Reserviere je Instanz einen CPU-Kern und 1,5 GiB Arbeitsspeicher.
2. Setze `CF_LAB_IMAGE` auf die Image-ID, `CF_LAB_SECRET` auf einen zufälligen Wert mit mindestens 32 Zeichen, `CF_LAB_REPLICAS` auf die Zahl der Instanzen und `CF_LAB_URLS` auf ihre Adressen, zum Beispiel `http://lab:8090`. Führe jede Instanz einzeln auf. Lass `CF_LAB_URLS` leer, solange keine Instanz läuft.
3. Sperre private, link-lokale, Metadaten- und eigene Adressen für das Netz `crawl-egress` in der Firewall des Hosts. Der Dienst selbst verbindet sich nur mit der öffentlichen Adresse der geprüften Website.

Jede Instanz misst immer nur eine Seite, damit parallele Arbeit die Werte nicht verfälscht. Antwortet keine Instanz, bleibt der Crawl gültig und die betroffenen Seiten zeigen keinen Messwert.

## Fehler beheben oder den Dienst abschalten

Startet der Dienst nicht, prüfe Prozessorlast, Arbeitsspeicher, Image, User-Namespaces und seccomp. Lass Sandbox und Netztrennung bestehen. Docker startet den Browser automatisch neu, solange er nicht angehalten wurde. Behebe nach drei gescheiterten Starts die Ursache und versuche es mit `node dist/cf.mjs start --home DIR` erneut. Mit `status` siehst du, ob er gerade läuft. Scheitert das Rendern während eines Crawls, verwendet der Bericht das ursprüngliche HTML und kennzeichnet das Ergebnis als unvollständig.

```sh
node dist/cf.mjs renderer --home "$HOME/crawl/instance" --disable
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Updates behalten dein selbst gewähltes Abbild bei. Baue das Image regelmäßig neu, um Sicherheitskorrekturen für Chromium zu erhalten, und bewahre die vorige Image-ID für eine Rückkehr auf. Sicherungen der Datenbank enthalten das Image nicht. Eine wiederhergestellte Installation startet ohne Rendering.
