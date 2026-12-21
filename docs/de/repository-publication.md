# Änderung am Repository freigeben und prüfen

Die Serveranbindung erweitert einen vorhandenen Vorschlag im Action Center. Sie ist standardmäßig ausgeschaltet. Vor dem Einschalten gelten die [Betriebsvoraussetzungen](github-runtime.md), die [Grenzen des GitHub-Adapters](github-forge.md) und die [eigene Lesefreigabe für die Sandbox](repository-read.md). Freigeben darf nur eine angemeldete Person mit Verwaltungsrechten für den Workspace und Zugriff auf die Aufgabe. Das Agentenmodul muss aktiv sein. API-Schlüssel, MCP-Berechtigungen und Agenten können nichts freigeben.

## Verbindung

Die [Serverrouten](../../apps/server/src/routes/repository.ts) beginnen mit `/api/v1/workspaces/:workspaceId` und verlangen `X-Crawl-Session` und `X-Crawl-Access`. `GET /repository` liefert die aktuelle Verbindung und ihre Revision. Der [OAuth-Ablauf](../../apps/server/src/github-grant.ts) prüft die signierte Auswahl, die installierende Person und die Installation. Pro Workspace ist eine Verbindung möglich. Jede Installation bleibt auch nach dem Trennen genau einer Organisation zugeordnet. Zum Trennen `action=disconnect` und die aktuelle `revision` an `POST /repository` senden.

## Eine Freigabe für ein Ergebnis

`POST /tasks/:packageId/repository` akzeptiert vier Aktionen als JSON. Die [Schnittstelle](../../packages/contracts/src/repository.ts) legt die Felder fest.

1. `review` benötigt die aktuelle `proposalId`. Vor der Entscheidung das Ergebnis, den Zugriffsumfang und die Prüfergebnisse anzeigen. Der Server signiert Vorschlag, Laufgeneration, Mitgliedschaft, Verbindungsrevision, Herkunft aus Branch oder Quarantäne, Basis- und Zielstand, Prüfsumme der Änderungen, Vorgang und Ablaufzeit. Das Token gilt höchstens 24 Stunden. Eine neue Prüfung ersetzt es.
2. `approve` benötigt das erhaltene `token` und `confirmed=true`. Der Server verbraucht das Token einmalig. Mit `read` ist keine Veröffentlichung möglich. Mit `pull_request` endet der Ablauf beim Entwurf. Mit `merge` umfasst die Freigabe auch das spätere Zusammenführen. Aus einer bloßen Anweisung entsteht kein Branch.
3. `recover` liest den ausstehenden Beleg für den Pull Request oder den Merge. Auch bei Wiederholung schreibt der Dienst nichts ins Repository und startet weder einen Merge noch eine Produktionsprüfung.
4. `reconcile` führt den freigegebenen Vorgang weiter. Ein Entwurf lässt sich nur bei unveränderten Versionsständen und Änderungen sowie erfolgreich bestandenen Prüfungen und einem erfolgreichen Abruf der zugehörigen Vorschau zusammenführen. Der Merge vermerkt `applied`. Erst wenn das Produktions-Deployment für den Merge-Commit vorliegt und die Nachprüfung auf der Workspace-Domain erfolgreich war, vermerkt der Dienst `verified`. Für Belege und Wirkungsmessung gelten weiterhin die jeweiligen Fachregeln.

## Unterbrechungen

Der Server speichert die Absicht vor dem Versand. Fehlt die Antwort, `{"action":"recover"}` senden. Der Dienst liest nur den ausstehenden Beleg und speichert ein bestätigtes Ergebnis lokal. Diese Anfrage darf wiederholt werden. Fehlt der Beleg, ist er widersprüchlich oder nicht abrufbar, bleibt `draft_pending` oder `merge_pending` mit Grund `unknown` bestehen. Mit `draft` oder `merged` ist dieser Abgleich abgeschlossen. `reconcile` erst senden, wenn der freigegebene Vorgang fortgesetzt werden soll. Falls der Branch bereits angelegt wurde und der passende Pull Request fehlt, bleibt der Vorgang bis zur Klärung offen. Den Status keinesfalls zurücksetzen, um einen weiteren Versand zu erzwingen.

Eine neue Verwaltungsperson kann bei unveränderter Verbindung bereits vorhandene Belege abgleichen. Nach einem Personen- oder Berechtigungswechsel ist vor weiteren Schreibzugriffen eine neue Freigabe nötig. Geänderte Versionsstände, fehlgeschlagene Prüfungen oder Fehler der Vorschau erfordern eine erneute Prüfung. Das Trennen sperrt weitere Aktionen über die bisherige Verbindung. Den ursprünglichen Vorgang aufbewahren und vor dem Wiederverbinden ausstehende externe Aktionen unabhängig überprüfen.

`node --test tests/db/repository.test.ts` nutzt eine temporäre PostgreSQL-Datenbank. Sämtliche externen Aktionen sind im Test simuliert.
