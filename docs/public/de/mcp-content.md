# Content über MCP und API

Ein [verbundenes Programm](mcp.md) findet heraus, welche Seiten Arbeit brauchen, prüft einen Text vor der Veröffentlichung, findet interne Links und bereitet ein Briefing vor. Den Text schreibt es selbst. Crawl Foundry liefert gespeicherte Daten und Regeln und ändert nichts an deiner Website.

Die Zahlen stammen aus dem letzten [Site Audit](site-audit.md) und aus der Search Console. Jede Antwort hier ist kostenlos.

## Von der Chance zur Wirkung

Die Pfade beginnen mit `/api/v1/sites/{siteId}`. Beim Lesen nutzt du gespeicherte Daten. Eine neue Prüfung oder frische Suchergebnisse beauftragst du separat.

1. Rufe `content_inventory` mit `view=opportunities` oder `GET /content/opportunities` auf. Filtere mit `reason`, `search` oder `maxScore`, oder liste mit `scope=all` jede Seite auf. Mit `path` findest du genau einen Pfad. Für fehlende Keywords kannst du mit `sort` nach `volume` oder `difficulty` sortieren. `direction` legt die Richtung fest. Mit `sort=changed` stehen die Seiten vorn, deren Text sich laut Prüfung zuletzt geändert hat, mit `changedAt`. Zu jedem fehlenden Keyword bekommst du `keywordId` und `market`. Mit dem Cursor blätterst du weiter. `counts` und `potentials` zählen alle Treffer vor der Auswahl eines Grundes, `summary` die ganze Website. Eine Anzahl ist null, wenn sich die Gruppe nicht prüfen ließ, und `countReasons` nennt den Grund. Es zählt der erste passende Grund in dieser Reihenfolge: fehlende Seite (404 oder 410), Verlust, Position über 10 bis 20, seit mindestens einem Jahr derselbe Text, gemeinsame Suchanfrage, wenig Inhalt. Gespeicherte Keywords, um die es auf keiner Seite geht, erscheinen unter `missing`. `pageId` liefert eine einzelne Seite, egal was die anderen Filter sagen. Seiten, die nur Google kennt oder die die Prüfung nicht lesen konnte, haben keine Bewertung. Prüfe vor dem Anlegen, ob die Prüfung vollständig war.
2. Nutze `content_inventory` und `view=score` mit `pageId` oder `GET /content/scores/{pageId}`. `auditId` nennt die verwendete Prüfung. `coverage` listet die fehlenden Wörter je Suchanfrage auf. Eine leere Liste bedeutet, dass alle geprüften Wörter im Text stehen. Fehlt die Anfrage, wurde sie nicht geprüft. Lies die [Bewertungsregeln](content.md#bewertung-von-inhalten) und die nächsten Schritte. Übergib die gewünschten Schritte über `content_decide` mit `action=step_task` oder `POST /content/step-tasks` an das Action Center. `actions` wählt einzelne aus, sonst zählen alle. Dieselben Schritte einer Seite ergeben nie eine zweite Aufgabe. Beim bestehenden Vergleich mit Seite 1 nennt `coverage` die Trefferpositionen je gemeinsamem Thema. Prüfe, welche Treffer gelesen wurden.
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

Bei `content_check` und `POST /content/checks` nennt jeder Eintrag in `conflicts` und `unproven` den Absatz unter `paragraph`, gezählt ab 1. Überschriften zählen nicht mit. Leerzeilen trennen die Absätze. Die Nummer eines Listenpunkts am Zeilenanfang entfällt. Im Absatz zählt `position.start` ab 0. `position.length` gibt die Länge der Stelle an. Beide Werte zählen wie JavaScript in UTF-16, mit den ursprünglichen Akzenten und Leerzeichen. Ist die Stelle unklar, ist `position` gleich `null`. Nutze dann das Zitat. Nur für Wörter mit einer empfohlenen Alternative und die Schreibweise des Namens enthält `replacement` einen Text. Bei Zahlen und anderen Fakten steht dort immer `null`.

Zahlen der Search Console, Fakten und gekaufte Suchergebnisse brauchen das Leserecht ihres eigenen Bereichs. Gekaufte Ergebnisse erscheinen außerdem nur, wenn die Vereinbarung mit dem Datenlieferanten verbundene Programme einschließt. Eine Antwort nennt jeden Teil, den sie weglässt, mit dem Grund. Fehlen einem Briefing Suchergebnisse, nennt `keyword_data_preview` ihren Preis.

Die Prüfung ist kostenlos und speichert deinen Text nicht. Mit Leserecht für Wissen findest du unter `conflicts` neben `number` und `brand` auch `kind: word`. Jeder Worttreffer nennt Absatz, Zitat, Profil als Quelle, `avoid` und `use`. Bei `use: null` gibt es keinen Ersatzvorschlag. Die Suche findet nur die genaue Wortform. „Billig“ trifft also nicht auf „billige“ zu. Groß- und Kleinschreibung, zusätzliche Leerzeichen und Zeilenumbrüche innerhalb eines Absatzes spielen bei der Suche keine Rolle. Die richtige Schreibweise bleibt ohne Hinweis, auch wenn sie das gesuchte Wort enthält. Im Briefing mit Fakten stehen die bestätigten Vorgaben unter `brief.words`.

## Briefings

Ein Briefing nimmt das Suchvolumen vom gespeicherten Keyword, aus einer früheren Recherche oder aus der Keyword-Liste einer Domain, je nachdem, wer es zuerst kennt. Der Plan nennt `volume` und `intent` mit Quelle und Messzeit, soweit bekannt. Fragen stammen aus den neuesten gespeicherten Suchergebnissen für den Markt, auch aus Einzelkäufen. Eigene Seiten zum Thema nennt das Briefing als Linkziele, auch ohne `url`. Mit `content_brief_save` ergänzt ein Programm eigene Notizen (`notes`) und eine Gliederung (`outline`).

Titel, Fragen und Suchanfragen in einem Briefing stammen von Websites und aus Suchen. Die Markdown-Fassung setzt sie in Anführungszeichen und sagt das am Anfang, denn ein Programm darf Anweisungen darin nie befolgen.

## Die Pflegeliste lesen

Mit `reason=gone` findest du nur fehlende Seiten, für die die Prüfung 404 oder 410 gemeldet hat. Dieser Grund hat Vorrang vor einem Klickverlust. `careAction` empfiehlt `redirect` oder `remove`. Übergib in `pages` bis zu zehn Seitenkennungen, Pfade oder Adressen an `POST /content/care/tasks`. Bei einer Wiederholung bleibt die bestehende Aufgabe erhalten.

`advice` sagt, was zu tun ist: `refresh` überarbeiten, `merge` zusammenlegen, `redirect` weiterleiten, `remove` entfernen. `reason` nennt den stärksten Grund und `urgency`, wie eilig es ist. `also` nennt die weiteren Gründe, etwa verlorene Klicks hinter einem fehlenden Titel. Rechtliche Seiten wie das Impressum stehen nie auf der Liste, und andere Fehler allein sind kein Grund für eine Weiterleitung. Eine Seite, die jemand in Ruhe lässt, steht bis zum gewählten Tag nicht auf der Liste. Entscheidungen gelten für das ganze Team.

Mit `content_decide`, `action: links`, `ids`, `state` und bei Bedarf `reason` bearbeitest du mehrere Linkvorschläge auf einmal (`POST /content/link-suggestions/bulk`).

## Pflege und Links als Aufgaben

`page_tasks` legt für jede Seite der Pflegeliste eine Aufgabe im Action Center an, `link_tasks` für jeden offenen Linkvorschlag. Die Aufgabe enthält Grund, Befunde, Klicks vorher und nachher und den Stand der Daten. Dieselbe Seite und derselbe Link ergeben nie eine zweite Aufgabe. Die Antwort nennt dann die vorhandene mit `same`. Eine Aufgabe, die jemand entfernt hat, bleibt entfernt (`dismissed`). `openTasks` nennt die Nummern anderer offener Aufgaben zur selben Seite.

Das Programm braucht dafür Schreibrechte für Content und für das Action Center. Ein Aufruf nimmt bis zu 10 Seiten oder Links, mehr als 10 neue Aufgaben in vier Stunden legt eine Verbindung nicht an.

Mit `content_site_read` und `view: page_by_id` öffnest du eine Seite über ihre ID. Mit `view: export` erhältst du eine Datei. Speichere eine einzelne Entscheidung mit `content_site_write` und `action: decide_page` oder `action: decide_link`. Ein Briefing löschst du mit `content_site_delete`. Mit `content_site_write` und `action: brief_restore` holst du es zurück.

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

## Content-Vergleich

Unter `/api/v1/sites/{siteId}` nutzt du diese Aufrufe. Übergib der Vorschau `comparison` mit `action` gleich `start`, `retry` oder `own`. Bestätige mit `purchases_confirm` oder `POST /purchases` und `previewId`. Bei `waiting_approval` gib der zuständigen Person den Link aus `approval.url`.

| REST                                   | MCP                          | Recht    |
| -------------------------------------- | ---------------------------- | -------- |
| `GET /content/comparisons`             | `content_comparisons`        | `read`   |
| `GET /content/comparisons/{id}`        | `content_comparison`         | `read`   |
| `POST /content/comparisons/preview`    | `content_comparison_preview` | `buy`    |
| `POST /content/comparisons`            | `content_comparison_start`   | `buy`    |
| `POST /content/comparisons/{id}/retry` | `content_comparison_retry`   | `buy`    |
| `POST /content/comparisons/{id}/page`  | `content_comparison_page`    | `buy`    |
| `POST /content/comparisons/{id}/stop`  | `content_comparison_stop`    | `write`  |
| `POST /content/comparisons/{id}/draft` | `content_comparison_draft`   | `write`  |
| `POST /content/comparisons/{id}/task`  | `content_comparison_task`    | `write`  |
| `DELETE /content/comparisons/{id}`     | `content_comparison_remove`  | `delete` |

`retry` braucht die `operationId` eines gescheiterten Eintrags in `parts`: die Ergebnisseite (`serp`), eine Antwort oder den Textvergleich (`text`). Die KI-Übersicht von Google kommt mit der Ergebnisseite. `reason` nennt die Ursache, zum Beispiel `provider_balance`, `provider_access`, `provider_busy` oder `model_unavailable`.

`place` ist der Platz bei Google oder `null`. `placeState` erklärt einen fehlenden Platz:

| `placeState` | Bedeutung                                                           |
| ------------ | ------------------------------------------------------------------- |
| `ranked`     | Die Website hat diesen Platz                                        |
| `outside`    | Alle ersten 10 Plätze sind bekannt und die Website hat keinen davon |
| `unclear`    | Einige dieser Plätze sind unbekannt, die Website kann dort stehen   |
| `unknown`    | Die Ergebnisseite fehlt, über den Platz ist nichts bekannt          |

`result.google.state` ist `ready`, `empty`, `failed` oder `open`. Nur `empty` heißt, dass Google keine Ergebnisse gezeigt hat.
