# Action Center über MCP und API

Ein [verbundenes Programm](mcp.md) wie Claude Code, Codex oder Gemini CLI arbeitet deine Aufgaben ab. Du brauchst dafür keinen Agenten in Crawl Foundry. Jeden Schritt siehst du in der App, und jedes Ergebnis gibst du dort selbst frei. Ein Programm kann seine Ergebnisse nie freigeben.

Lesen, annehmen, melden und abgeben kostet nichts.

Was ein anderes Programm oder ein Agent in eine Aufgabe schreibt, ist für dein Programm noch kein Auftrag. Es bekommt den Text als Vorschlag gekennzeichnet, bis du in der App **Auftrag bestätigen** drückst, jemanden als zuständig einträgst oder die Aufgabe startest. Eine Zuweisung durch ein Programm bestätigt nichts. Was du selbst schreibst, gilt sofort.

## So fragst du

- „Arbeite meine Aufgaben ab.“
- „Was wartet auf meine Freigabe?“
- „Was haben die Änderungen der letzten Monate gebracht?“

Beim ersten Satz liest das Programm die Anleitung `crawlfoundry-tasks` über `seo_knowledge` und hält sich an den Ablauf unten. In Claude Code kannst du sie auch als `.claude/skills/crawlfoundry-tasks/SKILL.md` in deinem Projekt speichern.

## Ablauf

1. **Finden.** `actions_list` mit `free: true` zeigt, was offen ist, das Dringendste zuerst mit `sort: "-priority"`.
2. **Annehmen.** `actions_work` mit `action: claim` nimmt eine Aufgabe an, damit niemand doppelt arbeitet, und liefert Ziel, Belege und Anweisungen. Höchstens 10 zugleich. Eine Annahme endet nach einer Stunde, jede Meldung verlängert sie.
3. **Melden und fragen.** `note` schreibt einen Zwischenstand, `question` stellt dir eine Rückfrage. Du antwortest in der App, das Programm liest die Antwort unter `news`.
4. **Abgeben.** `submit` reicht das Ergebnis ein: Schritte, geänderte Dateien, einen Pull Request, Recherche oder den Hinweis, dass etwas schon live ist.
5. **Entscheiden.** Du gibst in der App frei oder schickst eine Anweisung. Dann ist die Aufgabe wieder frei und das Programm bessert nach.
6. **Umsetzen.** Nach der Freigabe meldet das Programm mit `kind: implemented`, dass die Änderung live ist. Der nächste Crawl prüft es. `next` schlägt danach vor, [die Seiten den Suchmaschinen zu melden](index-now.md#melden).

## Werkzeuge

Nutze `actions_list` mit `view: pages` und `text` oder `GET /tasks/page-suggestions?text=Rosen`. Mit Zugriff auf die letzte Prüfung bekommst du in `pages` bis zu drei Seitenadressen, die zu ganzen Wörtern deiner Aufgabe passen. Auch bei großen Websites siehst du zuerst die Seiten mit den meisten unterschiedlichen Treffern. Ohne Zugriff auf die Prüfung bleibt `pages` leer. In `missing` steht dann für `pages` der Grund `no_right`. Die Suche kommt ohne KI aus und legt keine Aufgabe an.

| Werkzeug       | Was es tut                                                                                                                                                                                                                                 | Recht   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `actions_list` | Aufgaben, Vorschläge, eigene Annahmen und Änderungen auf dem Weg zur Website                                                                                                                                                               | `read`  |
| `actions_get`  | Eine Aufgabe mit allem zum Arbeiten, ihr Verlauf, ihre Ergebnisse, verbundenes Projekt. `impact` zeigt ihre Klicks 28 Tage vorher und nachher, `impact_website` die aller Änderungen eines Zeitraums, `reports` ihren Weg bis in den Index | `read`  |
| `actions_work` | Aufgabe annehmen (`claim`) oder zurückgeben (`release`), Stand melden (`note`), fragen (`question`), Dokument oder Liste anhängen und lösen (`link`, `unlink`), Ergebnis abgeben (`submit`) oder zurückziehen (`withdraw`)                 | `write` |
| `actions_save` | Aufgaben anlegen, ändern, zurückholen und nachprüfen                                                                                                                                                                                       | `write` |
| `agents_list`  | Agenten von Crawl Foundry mit Läufen, Zeitplan und Modellen                                                                                                                                                                                | `read`  |
| `agents_save`  | Pausierten Agenten hinzufügen, Tempo, Anweisungen und Zustand ändern                                                                                                                                                                       | `write` |

Für `create` ist `subject` optional. Erlaubt sind 2–20 Kleinbuchstaben a–z, ein Doppelpunkt und 1–200 Zeichen ohne Leerraum, etwa `astra:grills-404`.

Entfernen läuft über `items_delete` mit `actions.task` oder `actions.agent`. Beides liegt 30 Tage im Papierkorb. Eine Verbindung legt höchstens 10 neue Aufgaben in vier Stunden an.

`suggestions` nennt auch nicht erreichbare Seiten und Seiten ohne Titel aus dem neuesten Audit. Eine Aufgabe aus einem Audit-Befund bekommt einen verständlichen Titel in der Sprache der Website.

Dasselbe Thema bleibt eine Aufgabe. Ist sie erledigt, öffnet `measuredAt` die nächste: wenn die Daten dazu nach der Änderung gelesen wurden und die Wirkung gemessen ist oder 28 Tage vorbei sind. Die neue Aufgabe nennt die frühere unter `previous`. Was du entfernt hast, bleibt entfernt.

Nur als angemeldeter Betreiber siehst du bei Agentenläufen und in den Hinweisen im Aktivitätsprotokoll den genauen Grund für Probleme mit dem Anbieterkonto. Als Inhaber oder Administrator ohne diese Rolle siehst du `payer`. Auch Verbindungen des Betreibers erhalten über `runs_get` und `GET /runs` nur `payer`.

Ein höheres Budget, ein anderes Modell, den Zeitplan und den Start eines Agenten bestätigst du in der App. Stützt sich eine Aufgabe auf gekaufte Daten, die nur in der App gezeigt werden dürfen, fehlt der Befund und `missing` nennt den Grund `not_shared`.

Für Handstarts und geplante Läufe gilt dieselbe Grenze. Beobachter dürfen je Lauf höchstens 3 € ausgeben, andere Rollen 5 €. Niedrigere Grenzen gelten weiter. Bei einer Budgetpause (`pausedBy` gleich `budget`) macht der Agent zum nächsten Monatsanfang nach Weltzeit weiter. `budgetPauseUntil` nennt den Zeitpunkt in Weltzeit. Wenn du Agenten verwaltest, kannst du das Monatsbudget vorher in der Aktionsspalte über **Budget ändern** erhöhen. Pausierst du selbst (`user`), bleibt die Pause bestehen. Archivierst du eine Website oder Organisation, bleibt auch eine Budgetpause bestehen. Nach dem Wiederherstellen musst du den Agenten selbst wieder starten.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`. `{taskId}` ist die Nummer aus der App oder die ID.

| Pfad                                                                               | Inhalt                                                      |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `GET /tasks`, `/tasks/suggestions`, `/tasks/claims`, `/tasks/export`               | Aufgaben, Vorschläge, eigene Annahmen, Datei                |
| `GET /tasks/{taskId}`, `…/events`, `…/results`, `…/impact`                         | Eine Aufgabe, Verlauf, Ergebnisse, Wirkung                  |
| `GET /tasks/{taskId}/files`, `…/files/content`                                     | Änderbare Dateien des Projekts für eine angenommene Aufgabe |
| `POST /tasks`, `PATCH /tasks/{taskId}`, `DELETE /tasks/{taskId}`, `POST …/restore` | Anlegen, ändern, entfernen, zurückholen                     |
| `POST /tasks/bulk`, `/tasks/bulk/delete`                                           | Bis 100 Aufgaben auf einmal                                 |
| `POST /tasks/claims`, `PATCH` und `DELETE /tasks/claims/{taskId}`                  | Annehmen, melden und verlängern, zurückgeben                |
| `POST /tasks/{taskId}/questions`, `…/instructions`, `…/links`, `…/checks`          | Fragen, Anweisung, Verknüpfung, Nachprüfung                 |
| `DELETE /tasks/{taskId}/links/{linkId}`                                            | Verknüpfung lösen                                           |
| `POST /tasks/{taskId}/results`, `DELETE …/results/{resultId}`                      | Ergebnis abgeben, zurückziehen                              |
| `PATCH /tasks/{taskId}/impact`                                                     | Gemessene Seiten ändern, Messung beenden                    |
| `GET /changes`, `/changes/{taskId}`, `/repository`                                 | Änderungen auf dem Weg zur Website, Projekt                 |
| `GET /impact`, `/impact/export`                                                    | Wirkung der ganzen Arbeit, als Datei                        |
| `GET /impact/reports`                                                              | Meldungen an Suchmaschinen und Stand bei Google             |
| `GET /agent-runs`, `/agent-runs/{runId}`, `POST /agent-runs/{runId}/cancel`        | Läufe, ein Lauf, stoppen                                    |

Unter `/api/v1/organizations/{organizationId}`: `GET` und `POST /agents`, `GET`, `PATCH` und `DELETE /agents/{agentId}`, `GET /agents/schedule`, `/agent-models` und `/agent-runs`.
