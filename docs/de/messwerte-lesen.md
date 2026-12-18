# Gespeicherte Messwerte freigeben

[English](../measurement-reader.md) · [Betreiberleitfaden](betrieb.md)

Als Inhaber der Organisation kannst du einem Client vier Leserechte einzeln erteilen. Wähle die Website aus, kopiere die Workspace-ID unter **Einstellungen → Allgemein → Aktive Auswahl** und öffne **Einstellungen → Zugriff**. Wähle REST oder MCP, gib den genauen Client-Namen ein und markiere nur die benötigten Kennzahlen. Prüfe vor dem Bestätigen Website, Organisation und Umfang.

Der neue Schlüssel erlaubt auch das Lesen von Audits und Arbeitspaketen. [Importierte Rankings und Backlinks](marktbelege.md) gibst du separat frei. Bestehende Schlüssel behalten ihre bisherigen Rechte. Jeder Schlüssel gilt für eine Website, eine Schnittstelle und einen Client, bis du ihn widerrufst oder sein gewähltes Enddatum erreicht ist. Lege ihn im geschützten Speicher des Clients ab. Sende die Header `Authorization: Bearer <Schlüssel>` und `X-Crawl-Client: <Client>` an die angezeigte Adresse. Auch der MCP-Client muss sich mit diesem Namen melden. Der Schlüssel gehört weder in eine URL noch in den Chat.

## Zeitraum abrufen

Nutze GET unter `/api/v1/workspaces/{workspaceId}`. Für Streamable HTTP verbindest du dich mit `/mcp`, fragst die verfügbaren Werkzeuge ab und übergibst bei jedem Aufruf `workspaceId` und `span` als Zahl für den Zeitraum.

| REST-Beispiel                      | MCP-Werkzeug         | Freigabe       | Ergebnis                                                                       |
| ---------------------------------- | -------------------- | -------------- | ------------------------------------------------------------------------------ |
| `/measurements/search?span=7`      | `search_days`        | `googleSearch` | Klicks, Impressionen, Klickrate (%) und durchschnittliche Position             |
| `/measurements/visitors?span=30`   | `visitor_days`       | `monitoring`   | Besucher, Besuche, Seitenaufrufe, Absprungrate (%) und Besuchsdauer (Sekunden) |
| `/measurements/visibility?span=90` | `visibility_summary` | `visibility`   | Gespeicherte Antworten, verschiedene Fragen und Antworten mit Website-Zitat    |
| `/measurements/content?span=60`    | `content_summary`    | `content`      | Gespeicherte Inhaltsprüfungen und verschiedene geprüfte Seiten                 |

Die Schlüssel `7`, `30`, `60`, `90`, `180`, `365` und `480` stehen jeweils für genau so viele Tage, nie für Kalendermonate (siehe [Zeiträume](zeitraeume.md)). Der Zeitraum endet am letzten Berichtstag, bei den Dokumentzahlen am heutigen Tag. `30` bis zum 31. März umfasst damit den 2. bis 31. März. Die Schnittstelle lehnt `28`, eigene Datumsgrenzen, Filter und Aktualisierungsanfragen ab.

Für `search_days` kannst du folgende Argumente verwenden. Ersetze die Workspace-ID durch die ID der gewählten Website.

```json
{ "workspaceId": "36bdc871-635c-4c72-85e9-bfa066ddc885", "span": 7 }
```

Die erste Seite enthält die jüngsten 31 Tage. Übergib `nextCursor` als `cursor` mit demselben Werkzeug, Schlüssel, Workspace und Zeitraum. Bei `null` ist die letzte Seite erreicht. Hat sich der Bericht geändert, beginne ohne Cursor von vorn. Die Gesamtwerte gelten für den ganzen Zeitraum über alle Seiten hinweg.

## Abdeckung prüfen

- Vergleiche `period`, `calendar`, `availableFrom`, `fetchedAt`, `observedDays` und `expectedDays`. Jeder Bericht endet gestern nach UTC, am letzten vollständigen Tag. Die Search Console verwendet die pazifische Zeit und liefert endgültige Tage etwa drei Tage später: Diese Tage stehen ohne Werte in der Liste und `observedDays` bleibt unter `expectedDays`. Bei den Besuchern gelten die Tagesgrenzen der Quelle. Ein Bericht aus einer früheren Version kann noch mitten im letzten Tag enden: Prüfe `partialFinalDay` und `measuredThrough`. Zeitstempel sind Unix-Millisekunden.
- Eine Null als Zahl ist ein Messwert. Bei fehlenden oder doppelten Tagen steht `values: null`. Ein Bericht mit `partial` kann dennoch direkte Gesamtwerte enthalten. `stale` warnt vor älteren Daten oder einem fehlgeschlagenen Abruf. Prüfe den Hinweis unter `nextAction` in der Website-Ansicht.
- `totalsBasis: report` bezeichnet einen gespeicherten Gesamtwert für genau diesen Zeitraum. Bei `complete_days` liegen alle Tage vor. Positionen werden nach Impressionen gewichtet, Absprungrate und Dauer nach Besuchen. Die Zahl der verschiedenen Besucher bleibt bei solchen Ausschnitten unbekannt. Addiere Besucherzahlen nie über mehrere Tage. `unavailable` bedeutet, dass die Werte keinen Gesamtwert zulassen.
- Bei der Sichtbarkeit zählt der Beobachtungszeitpunkt bis `asOf` (UTC). Eine Antwort, die die Website oder eine Subdomain zitiert, zählt einmal. Bei `citationMatch: stored_host` muss der gespeicherte Host der Domain oder einer Subdomain entsprechen. Groß- und Kleinschreibung spielen keine Rolle. Abweichende Schreibweisen und explizite Ports können zu fehlenden Treffern führen. Über Markenerwähnungen sagt diese Zahl nichts aus.
- Für Inhaltsprüfungen zählt die letzte Bearbeitung jeder aktuell gespeicherten Prüfung. Null bedeutet, dass keine passenden Einträge vorliegen.

Die Werkzeuge geben keine Suchanfragen, einzelnen Besuche, Fragetexte, Antworten, Entwürfe oder Zugangsdaten aus. Jeder Aufruf kostet null Cent und liest lokale Daten. Der Client kann keine Daten abrufen lassen, Aufträge starten oder Inhalte veröffentlichen. Während der Laufzeit können neue Einträge hinzukommen. Tageswerte setzen einen gespeicherten Bericht der aktuellen Verbindung voraus. Ein Wechsel der Verbindung beendet diese Freigabe. Ein deaktiviertes Modul sperrt die zugehörigen Daten.

Widerrufe den Schlüssel unter **Einstellungen → Zugriff**. Der Widerruf sperrt den nächsten Aufruf einschließlich der nächsten Seite. Bereits gelesene Kopien können beim Client bleiben. REST meldet 400 bei falschem Cursor oder Zeitraum, 401 bei ungültigem oder widerrufenem Schlüssel, 403 bei fehlendem Recht, 404 bei einem anderen Workspace und 409 bei einer gleichzeitigen Änderung. Wechsle nie automatisch die Website.

Die [Schemas](../../packages/contracts/src/measurement-reader.ts) und [Clienttests](../../tests/contracts/measurement-reader.test.ts) decken REST und den TypeScript-MCP-Client über lokales Streamable HTTP mit den Profilen `2025-11-25` und `2026-07-28` ab. Starte nach der Installation der Abhängigkeiten `node --test --test-concurrency=1 tests/contracts/measurement-reader.test.ts tests/db/measurement-reader.test.ts`. Die Tests nutzen verwerfbare PostgreSQL-Datenbanken und simulierte Antworten der Datenquellen.
