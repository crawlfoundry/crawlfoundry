# Webvorschläge in der Keyword-Recherche

[English](../autocomplete.md) · [Lokale Entwicklung](README.md) · [Eigener Server](betrieb.md)

Autocomplete ist standardmäßig aus. Wähle für die Installation eine Quelle. Vorschläge abrufen kann, wer Schreibrechte für die Website und Zugriff auf das Keyword-Modul hat.

Ist eine Quelle eingerichtet, zeigt das Startfeld der [Keyword-Recherche](keyword-recherche.md) Vorschläge beim Tippen. Nach einer kurzen Pause und ab drei Zeichen fragt der Browser den Crawl-Foundry-Server. Der Server sendet Suchbegriff, Land und Sprache an die Quelle. Der Browser spricht nie mit Google, und die ausgehende Anfrage enthält weder Person noch Organisation noch Website. Ein Rechercheauftrag fragt seine Erweiterungen auf dieselbe Weise ab. In der Keyword-Liste fragt **Vorschläge abrufen** weiterhin erst, nachdem du Suchbegriff, Land, Sprache und Empfänger geprüft hast.

## Lokale Entwicklung

Wenn die lokale App läuft, beende sie mit `corepack pnpm dev:stop`. Lege die private Datei `autocomplete.json` neben dem Ordner `postgres` im Datenverzeichnis an. Unter Windows ist das `%LOCALAPPDATA%\CrawlFoundry\developer`, auf anderen Systemen `~/.local/share/CrawlFoundry/developer`.

Für Webvorschläge ohne Gateway genügt dieser Dateiinhalt.

```json
{ "direct": "google-web" }
```

Starte die App mit `corepack pnpm dev:local`. Um Autocomplete abzuschalten, verschiebe die Datei aus dem Verzeichnis und starte die App neu. Bei unveränderter Konfiguration bleibt der lokale Cache über Neustarts erhalten. Ein Wechsel der Quelle, der Gateway-Adresse oder des Tokens führt zu einem getrennten Cache.

## Eigener Server

Die Installation enthält den optionalen Dienst `suggestions`. Er verwendet das vorhandene Worker-Image und braucht keinen eigenen Browser oder privaten Gateway-Server. Aktiviere ihn nur, wenn du bestätigte Suchbegriffe, Sprache und Land an Google senden möchtest.

```sh
node dist/cf.mjs autocomplete --home DIR --direct google-web
node dist/cf.mjs status --home DIR
```

Prüfe `services.suggestions` auf `healthy`. Ein laufender Worker bestätigt noch keine Antwort der Quelle. Mit `node dist/cf.mjs autocomplete --home DIR --disable` schaltest du nur Vorschläge ab. Google-Zugänge, ein aktiver Marktkatalog und die Besucheranalyse bleiben erhalten. Bei einem eingerichteten Gateway musst du es vor dem Wechsel zu direkten Vorschlägen ausdrücklich abschalten. Der Wechsel startet einen neuen Cache.

Für ein eigenes Gateway verwende die [vollständige Quellenauswahl](../../deploy/templates/providers.md). Der Befehl `providers` ersetzt dabei die bisherige Auswahl. Gib alle gewünschten Quellen erneut an.

## Welche Daten die Quelle erhält

- **Direkte Websuche** sendet eine einzelne HTTPS-GET-Anfrage mit Suchbegriff, Land und Sprache an `suggestqueries.google.com/complete/search`. Die URL enthält den Suchbegriff. Schließe URLs aus den Protokollen für ausgehende Anfragen aus. Die direkte Suche benötigt weder Konto noch Cookies, Browser oder Gateway. Die Quelle kann Anfragen ablehnen oder das Antwortformat ändern.
- **Gateway** unterstützt weitere Suchbereiche. Ersetze das direkte Objekt durch ein Objekt mit `address` und `token`. Auf einem eigenen Server ist eine öffentliche HTTPS-Adresse ohne Pfad erforderlich. Lokal sind auch ein Pfad und HTTP über `127.0.0.1` möglich. Der Worker übermittelt `query`, `locale`, `country` und `vertical` als JSON mit Bearer-Token per POST an `/v1/suggest`. Kombiniere diese Konfiguration nie mit `direct`.

Die Keyword-Recherche hält Vorschläge sieben Tage in einem gemeinsamen Cache der Installation. Der Schlüssel ist ein Hash aus Quelle, Suchbegriff, Land und Sprache, ohne Person oder Website. Ein wiederholter Suchbegriff kommt ohne Anfrage aus diesem Cache. Beim Tippen sind 30 nicht zwischengespeicherte Abrufe pro Person und Minute möglich. Ein Auftrag fragt höchstens 400 Begriffe ab, vier pro Sekunde.

Vorschläge in der Keyword-Liste gelten nur für dein Konto, die Website und die aktuelle Zugriffsberechtigung. Der Cache gilt bis zu 30 Tage. Mit **Vorschläge aktualisieren** fragst du die Quelle erneut ab. Für neue Anfragen und Aktualisierungen gelten zusammen 20 Abrufe pro Person und 60 pro Organisation und Minute. Pro Organisation können bis zu acht Abrufe gleichzeitig offen sein. Eine gültige leere Liste bedeutet, dass es keine Treffer gab. Warte bei einem Fehler 20 Sekunden, bevor du es erneut versuchst. Der Worker folgt keinen Weiterleitungen, wiederholt fehlgeschlagene Anfragen nicht automatisch und wechselt nie die Quelle. Bereits gespeicherte Keywords bleiben verfügbar.
