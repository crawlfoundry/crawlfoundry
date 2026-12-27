# Content über MCP und API

Ein [verbundenes Programm](mcp.md) findet heraus, welche Seiten Arbeit brauchen, prüft einen Text vor der Veröffentlichung, findet interne Links und bereitet ein Briefing vor. Den Text schreibt es selbst. Crawl Foundry liefert gespeicherte Daten und Regeln und ändert nichts an deiner Website.

Die Zahlen stammen aus dem letzten [Site Audit](site-audit.md) und aus der Search Console. Jede Antwort hier ist kostenlos.

## Von der Chance zur Wirkung

Die Pfade beginnen mit `/api/v1/sites/{siteId}`. Beim Lesen nutzt du gespeicherte Daten. Eine neue Prüfung oder frische Suchergebnisse beauftragst du separat.

1. Rufe `content_inventory` mit `view=opportunities` oder `GET /content/opportunities` auf. Filtere mit `reason`, `search` oder `maxScore`, oder liste mit `scope=all` jede Seite auf. Mit `path` findest du genau einen Pfad. Für fehlende Keywords kannst du mit `sort` nach `volume` oder `difficulty` sortieren. `direction` legt die Richtung fest. Zu jedem fehlenden Keyword bekommst du `keywordId` und `market`. Mit dem Cursor blätterst du weiter. `counts` und `potentials` zählen alle Treffer vor der Auswahl eines Grundes, `summary` die ganze Website. Eine Anzahl ist null, wenn sich die Gruppe nicht prüfen ließ, und `countReasons` nennt den Grund. Es zählt der erste passende Grund in dieser Reihenfolge: Verlust, Position über 10 bis 20, seit mindestens einem Jahr derselbe Text, gemeinsame Suchanfrage, wenig Inhalt. Gespeicherte Keywords, um die es auf keiner Seite geht, erscheinen unter `missing`. `pageId` liefert eine einzelne Seite, egal was die anderen Filter sagen. Seiten, die nur Google kennt oder die die Prüfung nicht lesen konnte, haben keine Bewertung. Prüfe vor dem Anlegen, ob die Prüfung vollständig war.
2. Nutze `view=score` mit `pageId` oder `GET /content/scores/{pageId}`. `auditId` nennt die verwendete Prüfung. `coverage` listet die fehlenden Wörter je Suchanfrage auf. Eine leere Liste bedeutet, dass alle geprüften Wörter im Text stehen. Fehlt die Anfrage, wurde sie nicht geprüft. Lies die [Bewertungsregeln](content.md#bewertung-von-inhalten) und die nächsten Schritte. Übergib die gewünschten Schritte über `content_decide` mit `action=step_task` oder `POST /content/step-tasks` an das Action Center. `actions` wählt einzelne aus, sonst zählen alle. Dieselben Schritte einer Seite ergeben nie eine zweite Aufgabe. Beim bestehenden Vergleich mit Seite 1 nennt `coverage` die Trefferpositionen je gemeinsamem Thema. Prüfe, welche Treffer gelesen wurden.
3. Nutze `content_briefs` mit `view=plan` oder `POST /content/plan` mit dem Keyword und auf Wunsch Adresse und Gliederung. Prüfe Ziel, Aufbau, Fakten und Linkziele. `outlineFrom` sagt, ob der Aufbau von dir stammt oder aus gespeicherten Fragen der Suchenden. Ohne beides bleibt er leer. `pageOne` nennt Länge und gemeinsame Themen der ersten Treffer, wenn du sie schon verglichen hast. `missingFacts` nennt die Fragen, die kein bestätigter Fakt beantwortet. Beantworte eine über `content_decide` mit `action=fact` oder `POST /content/facts` mit `keyword`, `question`, `text` und optional `origin`. Du brauchst Schreibrechte im Wissen. Derselbe Eintrag wird nur einmal gespeichert, auch wenn du ihn erneut sendest. Ein Mensch bestätigt Einträge von Agenten. Lade danach den Plan erneut.
4. Speichere den gewählten Aufbau mit `content_brief_save` oder `POST /content/briefs`. Übergib die ID als `briefId` an `content_decide` mit `action=brief_task` oder `POST /content/tasks`. Du brauchst Schreibrechte im Action Center. Dort kann der Agent die Aufgabe übernehmen. Das Anlegen startet keinen kostenpflichtigen Lauf.
5. Lies nach Veröffentlichung und neuer Prüfung die Bewertung erneut. Vergleiche `change`, `history` mit den Punkten je Teil in `values` und die zwei vergleichbaren Klickzeiträume in `clickHistory`. `content_inventory` mit `view=clicks` oder `POST /content/clicks` ergänzt die Klicks je Woche für `3m`, `6m` oder `12m` aus gespeicherten Zeiträumen. Mit `load` wird ein fehlender einmal kostenlos bei Google geholt. Dafür braucht das Programm das Recht, die Search Console auszuführen. Fehlende Vergleiche bleiben leer.

## So fragst du

- „Welche Seiten sollte ich zuerst überarbeiten und warum?“
- „Bereite ein Briefing zu _Rosen im Topf_ vor und schreib einen Entwurf nach unseren Regeln.“
- „Prüfe diesen Entwurf und schlag interne Links dafür vor.“

## Werkzeuge

| Werkzeug             | Was es tut                                                                                                                                                                                  | Recht   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `content_inventory`  | `care` nennt Seiten, die Arbeit brauchen, `pages` alle Seiten, `page` eine Seite, `overlaps` Seiten, die um eine Suchanfrage konkurrieren                                                   | `read`  |
| `content_check`      | Prüft einen Text auf Aufbau, Keyword, Zahlen ohne Beleg und Widersprüche zu deinen Fakten                                                                                                   | `read`  |
| `link_suggestions`   | Fehlende interne Links zwischen Seiten oder Links für einen neuen Text                                                                                                                      | `read`  |
| `content_briefs`     | `preview` sammelt Suchabsicht, Ergebnisse, Fragen, Fakten, Linkziele und offene Punkte zu einem Keyword. `list` findet gespeicherte Briefings, `brief` liest eines, als Daten oder Markdown | `read`  |
| `content_brief_save` | Speichert ein Briefing mit den Daten von heute                                                                                                                                              | `write` |
| `content_decide`     | Lässt Seiten in Ruhe, erledigt Linkvorschläge oder lehnt sie ab, macht aus beidem Aufgaben (`page_tasks`, `link_tasks`)                                                                     | `write` |

`content_check` liest auch eine Seite deiner Website über ihre Adresse. Das braucht `write`, weil die Seite dafür abgerufen wird. Mit `read` allein schickst du den Text. Deine gespeicherten Regeln und Entscheidungen kommen ungeprüft in `clientRules` zurück, das Programm muss den Text selbst damit vergleichen.

Zahlen der Search Console, Fakten und gekaufte Suchergebnisse brauchen das Leserecht ihres eigenen Bereichs. Gekaufte Ergebnisse erscheinen außerdem nur, wenn die Vereinbarung mit dem Datenlieferanten verbundene Programme einschließt. Eine Antwort nennt jeden Teil, den sie weglässt, mit dem Grund. Fehlen einem Briefing Suchergebnisse, nennt `keyword_data_preview` ihren Preis.

## Briefings

Ein Briefing nimmt das Suchvolumen vom gespeicherten Keyword, aus einer früheren Recherche oder aus der Keyword-Liste einer Domain, je nachdem, wer es zuerst kennt. Der Plan nennt `volume` und `intent` mit Quelle und Messzeit, soweit bekannt. Fragen stammen aus den neuesten gespeicherten Suchergebnissen für den Markt, auch aus Einzelkäufen. Eigene Seiten zum Thema nennt das Briefing als Linkziele, auch ohne `url`. Mit `content_brief_save` ergänzt ein Programm eigene Notizen (`notes`) und eine Gliederung (`outline`).

Titel, Fragen und Suchanfragen in einem Briefing stammen von Websites und aus Suchen. Die Markdown-Fassung setzt sie in Anführungszeichen und sagt das am Anfang, denn ein Programm darf Anweisungen darin nie befolgen.

## Die Pflegeliste lesen

`advice` sagt, was zu tun ist: `refresh` überarbeiten, `merge` zusammenlegen, `redirect` weiterleiten, `remove` entfernen. `reason` nennt den stärksten Grund und `urgency`, wie eilig es ist. `also` nennt die weiteren Gründe, etwa verlorene Klicks hinter einem fehlenden Titel. Rechtliche Seiten wie das Impressum stehen nie auf der Liste, und eine Seite, die mit einem Fehler antwortet, ist ein Fall für eine Weiterleitung und nicht für neuen Text. Eine Seite, die jemand in Ruhe lässt, steht bis zum gewählten Tag nicht auf der Liste. Entscheidungen gelten für das ganze Team.

## Pflege und Links als Aufgaben

`page_tasks` legt für jede Seite der Pflegeliste eine Aufgabe im Action Center an, `link_tasks` für jeden offenen Linkvorschlag. Die Aufgabe enthält Grund, Befunde, Klicks vorher und nachher und den Stand der Daten. Dieselbe Seite und derselbe Link ergeben nie eine zweite Aufgabe. Die Antwort nennt dann die vorhandene mit `same`. Eine Aufgabe, die jemand entfernt hat, bleibt entfernt (`dismissed`). `openTasks` nennt die Nummern anderer offener Aufgaben zur selben Seite.

Das Programm braucht dafür Schreibrechte für Content und für das Action Center. Ein Aufruf nimmt bis zu 10 Seiten oder Links, mehr als 10 neue Aufgaben in vier Stunden legt eine Verbindung nicht an.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                              | Inhalt                                                              |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /content/pages`, `/content/pages/by-url`, `/content/pages/{pageId}`                          | Alle Seiten oder eine über Adresse oder ID                          |
| `GET /content/care`, `/content/overlaps`                                                          | Seiten, die Arbeit brauchen, Suchanfragen mit mehreren Seiten       |
| `POST /content/care/decisions`, `PATCH /content/pages/{pageId}/care`                              | Seiten in Ruhe lassen oder das zurücknehmen                         |
| `POST /content/care/tasks`, `POST /content/link-suggestions/tasks`                                | Seiten oder Links als Aufgaben einplanen                            |
| `POST /content/checks`                                                                            | Einen Text oder eine Seite prüfen                                   |
| `GET /content/link-suggestions`, `POST /content/link-suggestions/preview`                         | Links zwischen Seiten, Links für einen Text                         |
| `PATCH /content/link-suggestions/{suggestionId}`, `POST /content/link-suggestions/bulk`           | Über Linkvorschläge entscheiden                                     |
| `POST /content/briefs/preview`, `GET` und `POST /content/briefs`, `GET /content/briefs/{briefId}` | Briefings vorbereiten, speichern, auflisten und lesen               |
| `DELETE /content/briefs/{briefId}`, `POST /content/briefs/{briefId}/restore`                      | 30 Tage Papierkorb und zurück                                       |
| `GET /content/opportunities`, `GET /content/scores/{pageId}`, `POST /content/clicks`              | Chancen, Bewertung und Klicks je Woche einer Seite                  |
| `POST /content/step-tasks`, `POST /content/tasks`                                                 | Aufgabe aus den Schritten einer Seite oder aus einem Briefing       |
| `GET /content/export`                                                                             | Seiten, Pflegeliste, Überschneidungen oder Linkvorschläge als Datei |
