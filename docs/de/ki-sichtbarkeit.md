# KI-Sichtbarkeit mit einem lokalen Modell messen

[English](../visibility.md) · [Lokale Entwicklung](README.md)

Prompts, manuell erfasste Antworten und die Auswertung funktionieren ohne Modell. Modellabfragen sind zunächst deaktiviert. Verwende ein kostenloses lokales Modell, das offline läuft und das Format für Chat Completions unterstützt. Beschränke den Dienst auf Loopback und verhindere die Weiterleitung von Fragen oder kostenpflichtige Werkzeugaufrufe. Wie der eigene Dienst Anfragen verarbeitet, kann die Anwendung nicht überprüfen.

Für die dauerhafte lokale Entwicklung legst du die private Datei `visibility.json` neben dem Ordner `postgres` an. Unter Windows liegt sie in `%LOCALAPPDATA%\CrawlFoundry\developer`, auf anderen Systemen in `~/.local/share/CrawlFoundry/developer`. Trage die genaue Modellkennung aus der Antwort des Dienstes und seinen lokalen Port ein. So kann die Datei aussehen.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```

Starte die Anwendung mit `corepack pnpm dev:local` neu. Bei einem selbst betriebenen App-Prozess kannst du dasselbe JSON in `CF_VISIBILITY_LOCAL` hinterlegen. In einem Container muss der Dienst über die Loopback-Adresse des App-Prozesses erreichbar sein. Die Standardinstallation enthält kein Modell. Zum Abschalten entfernst du die Konfiguration und startest die Anwendung neu. Pausiere vorher die Zeitpläne, wenn du die Freigabe dauerhaft zurückziehen möchtest.

## Antwort erfassen

1. Speichere unter **KI-Sichtbarkeit → Prompt Explorer** eine Frage für eine Website oder öffne einen vorhandenen Prompt. Inhaber, Administratoren und Personen mit Verwaltungsrechten für die Website können Abfragen freigeben.
2. Wähle **Modell abfragen**. Prüfe Frage, Markt, Sprache, Modell und die Obergrenze von 0,00 €. Erst deine Bestätigung startet die Abfrage. Der Markenname bleibt in der Anwendung, sofern er nicht in der Frage steht.
3. Für regelmäßige Messungen nimmst du den Prompt ins Tracking auf und wählst **Abfragen planen**. Bestätige das tägliche oder wöchentliche Intervall und 1 bis 30 Abfragen. Die erste Abfrage läuft nach einem vollen Intervall. Der Zeitplan funktioniert bei geschlossenem Browser. **Zeitplan pausieren** verhindert auch das Speichern einer gerade laufenden Antwort. Änderungen am Prompt, an Rechten und Modulen sowie eine Wiederherstellung können eine neue Freigabe erfordern.
4. Unter **Letzte Abfragen** siehst du auch Fehlversuche. Bei einem mehrtägigen Trend wählst du den Messtag in UTC und öffnest im Verlauf das Modell. Prüfe den Wortlaut, den Zeitpunkt, die mitgelieferten Zitate und die weiteren Quellen. Die Anwendung überprüft weder den Inhalt der Seiten noch die Aussagen des Modells.

## Grenzen und Schnittstelle

Jeder Versuch belegt vor dem Versand einen Platz. In jeweils 24 Stunden sind höchstens zehn Versuche je Website und 100 je Installation möglich, einschließlich Fehlversuchen. Es läuft immer nur eine Abfrage. Mehrere verpasste Termine werden zu einer fälligen Abfrage zusammengefasst. Ein Versuch mit unklarem Ausgang wird nicht automatisch wiederholt. Nur vollständige Antworten gehen in die Nennungsquote ein. Auch wenn du eine Antwort löschst, zählt der Versuch weiter zum Kontingent. Das Protokoll speichert weder Fragetext noch Antworten oder Quellen-URLs.

Die feste Schnittstelle lautet `POST http://127.0.0.1:<port>/v1/chat/completions`. Der Dienst muss eine einzige Antwort ohne Streaming mit `max_tokens: 512` unterstützen. Innerhalb von 30 Sekunden muss er die konfigurierte Modellkennung, eine Assistentenantwort und `finish_reason: "stop"` liefern. Die Antwort darf höchstens 256 KiB groß sein. Zugangsdaten, Weiterleitungen und Werkzeugaufrufe werden nicht unterstützt. Optionale Quellenmarkierungen in `message.annotations` vom Typ `url_citation` brauchen eine URL sowie gültige Start- und Endpositionen. Die optionale Liste `sources` auf der obersten Ebene enthält weitere öffentliche URLs. Je Liste sind bis zu 50 HTTP- oder HTTPS-URLs ohne Zugangsdaten, besondere Ports, Parameter oder Fragmente erlaubt. Links allein im generierten Text zählen für keine der beiden Listen.
