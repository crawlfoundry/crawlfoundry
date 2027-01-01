# Action Center über MCP und API

Ein [verbundenes Programm](mcp.md) wie Claude Code, Codex oder Gemini CLI arbeitet deine Aufgaben ab. Du brauchst dafür keinen Agenten in Crawl Foundry. Jeden Schritt siehst du in der App, und jedes Ergebnis gibst du dort selbst frei. Ein Programm kann seine Ergebnisse nie freigeben.

Lesen, annehmen, melden und abgeben kostet nichts.

Was ein anderes Programm oder ein Agent in eine Aufgabe schreibt, ist für dein Programm noch kein Auftrag. Es bekommt den Text als Vorschlag gekennzeichnet, bis du in der App **Auftrag bestätigen** drückst, jemanden als zuständig einträgst oder die Aufgabe startest. Eine Zuweisung durch ein Programm bestätigt nichts. Was du selbst schreibst, gilt sofort.

## Vorschläge prüfen

Mit Leserecht im Action Center nutzt du `actions_list` mit `view: review` oder `GET /suggestions` unter `/api/v1/sites/{siteId}`. Du siehst je Vorschlag die Kennung, die Seiten, die Aussage, die Schritte, den Nutzen mit Grund und bis zu drei Belege mit Datum. Fehlt im Bild ein Wert, liegt keine passende Messung vor. Die Übersicht zeigt auch, welche Quellen Daten geliefert haben und wie viele Hinweise aus welchem Grund fehlen. Dein Programm braucht Leserechte für die jeweilige Quelle, um Zahlen zu sehen, Vorschläge zu prüfen oder eine Entscheidung in der Ablage zurückzunehmen. Es wird nichts gekauft.

REST und MCP liefern im optionalen Feld `subject` dieselben gespeicherten Angaben als `path`, `term` oder `rule`. Bei älteren Einträgen oder fehlendem Zugriff auf den Beleg können sie fehlen. Eine Gruppe hat eine `ref`. Die Aussage nennt die gesamte Seitenzahl, `pages` zeigt die ersten fünf Adressen. Du bekommst eine Entscheidung mit `pageCount` für die ganze Gruppe. Auch in der Ablage steht sie einmal.

Im Auftrag unter `actions_get` mit `view: brief` oder `GET /tasks/{taskId}` findest du die Beispiele in `task.pages`, die Seitenzahl in `finding.facts.pageCount` und nach einer eindeutigen Nachprüfung die Zahl der verbliebenen Treffer in `recheck.facts.remaining`. Die erste Seite steht für die Gruppe. Behebe die Ursache auf allen betroffenen Seiten. Prüfe dafür zuerst die gemeinsame Vorlage.

Mit `view: count` oder `GET /suggestions/count` siehst du, wie viele Vorschläge aus der letzten Durchsicht noch offen sind. Vor der ersten Durchsicht sind beide Felder leer. Mit `view: archive` oder `GET /suggestions/archive` liest du abgelehnte und entfallene Einträge, die neuesten zuerst. Für die nächste Seite nutze den zurückgegebenen Verweis. Der Export der Organisation mit `kind: actions.suggestions` enthält die Entscheidungen für die Websites, die du lesen darfst. Mit `sites` grenzt du die Auswahl ein.

Mit Schreibrecht übergibst du deine Wahl als `choice` an `actions_save` mit `action: decide` oder sendest dasselbe `{"choice": ...}` an `POST /suggestions/decision`. Nimm die Kennungen aus der Durchsicht.

| Deine Wahl                                             | Folge                                                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `{"kind":"plan","refs":["…"]}`                         | Alle ausgewählten Aufgaben stehen mit ihren Belegen in „Geplant“. Würdest du damit über 200 offene Aufgaben kommen, wird keine angelegt. |
| `{"kind":"reject","ref":"…","reason":"not_relevant"}`  | „Passt nicht“ sperrt das Thema für diese Website.                                                                                        |
| `{"kind":"reject","ref":"…","reason":"wrong_finding"}` | „Stimmt nicht“ wartet auf wesentlich andere Messwerte. Ein neues Datum allein genügt nicht.                                              |
| `{"kind":"reject","ref":"…","reason":"later"}`         | „Später“ lässt den Vorschlag nach vier Wochen wieder zu, wenn er noch zutrifft.                                                          |
| `{"kind":"undo","decisionId":"…"}`                     | Du nimmst eine Ablehnung zurück oder entfernst eine eingeplante Aufgabe, solange sie unberührt ist.                                      |

Bei jeder Entscheidung siehst du die Kennung, wer entschieden hat und wann. War jemand schneller, zeigt `current` den verfügbaren Stand. Öffne die Durchsicht erneut. Bei `worked` bleibt die bereits bearbeitete Aufgabe erhalten.

## So fragst du

- „Arbeite meine Aufgaben ab.“
- „Was wartet auf meine Freigabe?“
- „Was haben die Änderungen der letzten Monate gebracht?“

Beim ersten Satz liest das Programm die Anleitung `crawlfoundry-tasks` über `seo_knowledge` und hält sich an den Ablauf unten. In Claude Code kannst du sie auch als `.claude/skills/crawlfoundry-tasks/SKILL.md` in deinem Projekt speichern.

## Ablauf

Unter **Action Center → Plan** öffnet sich standardmäßig das **Board**. Öffne dort die Karte oder wähle **Liste**, um eine Aufgabe neben ihrer Zeile zu sehen. In beiden Ansichten prüfst du das Ergebnis selbst in der App. Sind 200 Aufgaben offen, schließe zuerst eine ab, bevor du eine andere wieder öffnest.

1. **Finden.** `actions_list` mit `free: true` zeigt, was offen ist, das Dringendste zuerst mit `sort: "-priority"`. Der Seitenfilter unterscheidet `/A` und `/a`. Mit `changedSince` siehst du auch Änderungen an Priorität und Zuständigkeit.
2. **Annehmen.** `actions_work` mit `action: claim` nimmt eine Aufgabe an, damit niemand doppelt arbeitet, und liefert Ziel, Belege und Anweisungen. Höchstens 10 zugleich. Eine Annahme gilt normalerweise eine Stunde. Mit `minutes` wählst du 5 bis 240 Minuten. Mit einer Meldung beginnt die gewählte Frist erneut. Wiederholst du die Anfrage nach der nächsten Aufgabe mit demselben `key`, bleibt es bei der ersten Annahme. Nach deren Ende brauchst du einen neuen `key`.
3. **Melden und fragen.** `note` schreibt einen Zwischenstand, `question` stellt dir eine Rückfrage. Bis du in der App antwortest, kann das Programm den Stand melden, aber kein Ergebnis abgeben. Es liest deine Antwort unter `news`. Bei 200 Schritten oder 50 Anweisungen bleibt ein Platz für deine Antwort auf die offene Rückfrage frei.
4. **Abgeben.** `submit` reicht das Ergebnis ein: Schritte, geänderte Dateien, einen Pull Request, Recherche oder den Hinweis, dass etwas schon live ist.
5. **Entscheiden.** Du gibst das Ergebnis in der App frei oder schickst es mit einer Anweisung zurück. Die Rückgabe startet keinen bezahlten Lauf. Ein bestätigter Zeitplan gilt weiter. Steht die Antwort von GitHub noch aus, prüft Crawl Foundry zuerst, was dort angekommen ist. Bis dahin kannst du die Aufgabe weder entfernen noch neu zuweisen.
6. **Umsetzen.** Nach der Freigabe meldet das Programm mit `kind: implemented`, dass die Änderung live ist. Der nächste Crawl prüft Auditbefunde und gemeldete Änderungen an deinen Seiten. Suchaufgaben warten auf neue Suchdaten für den nächsten Zeitraum. `next` schlägt danach vor, [die Seiten den Suchmaschinen zu melden](index-now.md#melden).

## Vorschläge durchsehen

Öffne **Action Center → Vorschläge**. Links stehen alle offenen Vorschläge, rechts siehst du einen davon: was gemessen wurde, was du tun sollst, was es bringt und woher die Zahlen kommen. Mit **Übernehmen** kommt die Aufgabe in die Spalte **Geplant**. Mit **Ablehnen** wählst du einen Grund.

Passen mehrere eigene Seiten zu einem Suchbegriff, schlägt dir das Action Center die passendste zum Verbessern vor. Passen nur Ratgeber oder Glossareinträge, entfällt der Vorschlag.

Passen zwei Seiten gleich gut, gewinnt die mit mehr Impressionen aus einem vollständigen Bericht der Search Console. Fehlen diese Zahlen, zählt, wie genau die Seite das Thema trifft. Bei gleichem Suchvolumen siehst du bevorzugt die Schreibweise aus dem Seitentitel oder der Überschrift.

Nach einem Update kannst du Befunde aus dem vorherigen Regelstand weiter einplanen, wenn die Prüfung gleich geblieben ist. Für geänderte Prüfungen oder ältere Befunde öffnest du über den Knopf im Reiter ein neues Site Audit.

Prüfe ältere Hinweise auf langsame Antworten und kaputte externe Links mit einem neuen Site Audit. Bei kaputten externen Links und internen Weiterleitungen siehst du alle betroffenen Seiten. Seiten mit demselben einzigen Ziel stehen zusammen. Eine Seite mit mehreren Zielen bekommt eine eigene Karte.

Ältere Prüfungen haben bei langen Titeln und Beschreibungen manchmal nur den Anfang gespeichert. Lässt sich die Übereinstimmung des ganzen Texts nicht belegen, bleiben die Gruppen bis zur nächsten Prüfung getrennt.

Wenn mehrere Seiten dieselbe Korrektur brauchen, planst du eine Aufgabe für alle Seiten. Das gilt für gleiche Titel oder Beschreibungen und für kaputte Links zum selben Ziel samt Fehlerseite. Zu große Seiten erscheinen zusammen, die größten zuerst. Selbst bei 250 Seiten belegt die Gruppe einen der 200 Plätze. Den vollständigen Befund öffnest du aus der Aufgabe im Site Audit. Unterschiedliche kaputte Linkziele bleiben getrennt. Du kannst die ganze Gruppe ablehnen oder die Entscheidung zurücknehmen, solange niemand an der Aufgabe arbeitet. Eine zusätzliche Seite allein bringt eine abgelehnte Gruppe nicht zurück.

Solange die Aufgabe offen ist oder auf Nachprüfung wartet, erscheinen die zugehörigen Seiten nicht erneut. Meldet die nächste vergleichbare Prüfung noch Treffer, siehst du unter „Weiter vorhanden“, wie viele Seiten betroffen sind. Erst wenn ein vollständiges Site Audit alle zugehörigen Seiten geprüft hat und der Fehler überall behoben ist, gilt die Aufgabe als behoben.

Bei einem Klickverlust siehst du beide Zeiträume im Beleg. Wir vergleichen gleich lange, direkt aufeinanderfolgende Zeiträume von jeweils mindestens vier Wochen. Unter **Abgelegt** siehst du die gespeicherte Seite und den Suchbegriff oder den Namen der Fehlerregel, sofern vorhanden.

- **Passt nicht:** Das Thema kommt nicht wieder.
- **Stimmt nicht:** Deine Entscheidung gilt für alle Schreibweisen auf der Karte. Nimmst du sie zurück, siehst du die Gruppe wieder. Ein geänderter Messwert kann das Thema zurückbringen. Ein neues Datum allein genügt nicht.
- **Später:** Er kommt nach vier Wochen wieder, wenn er dann noch stimmt.

Danach siehst du den nächsten Vorschlag. Mit **Rückgängig** nimmst du eine Entscheidung zurück, solange niemand an der Aufgabe arbeitet. Unter **Abgelegt** steht alles Abgelehnte und Überholte mit Grund und Datum. Dort holst du es auch zurück. Gibt es nichts zu tun, siehst du, welche Daten geprüft wurden und was für einen Vorschlag nicht gereicht hat. Der Nutzen ist eine grobe Einschätzung. Zusätzliche Klicks sind nicht garantiert.

Nutze `actions_list` mit `{"view":"suggestions"}` oder `GET /tasks/suggestions`. Du erhältst `id`, `action`, `rationale`, `benefit`, `checkedAt` und `facts`. Weitere Belege stehen in `support`. Übergib die gewählte Kennung als `suggestion` an `actions_save` mit `action` gleich `create`. Hat sich der Befund geändert, rufe die Liste erneut ab.

Eine Keyword-Lücke muss zu deiner Website und deinem Einzugsgebiet passen. Dafür braucht es einen bestätigten Wettbewerber. Die Search Console hat Vorrang vor Schätzungen. Ein Positionsverlust setzt gemeinsame Suchanfragen, genügend Einblendungen in beiden Zeiträumen und vergleichbare Wochentage voraus. Steigende Klicks schließen einen Verlust aus. Bei saisonaler Nachfrage und rund um Weihnachten brauchst du den Vorjahresvergleich.

### Wann du einen Vorschlag siehst

- Bei Keyword-Lücken bilden dieselben Wörter ein Thema, auch in anderer Reihenfolge oder mit Wiederholungen. Ab vier Buchstaben entfällt ein abschließendes s. Die Variante mit den meisten geschätzten Suchen steht vorn. Weitere Schreibweisen findest du bei den Belegen. Nur weiterhin passende Aufgaben zählen bei der Suche nach Doppelungen.
- Zum Vergleich mit deinen Seiten entfallen ab fünf Buchstaben die Endungen en, e, n oder s. Orte zählen nur im Land deiner Website. Ohne Land zählt nur ein eindeutiger Ort. Passt genau eine eigene Seite, schlägt die Karte vor, sie zu verbessern. Bei mehreren passenden Seiten entfällt der automatische Vorschlag. REST und MCP zeigen deine Seite in `pages`, bei den einzelnen Vorschlägen in `facts.targetPage`. Die Adresse des Wettbewerbers bleibt ein Beleg.
- Für die Themen zählt bevorzugt eine vollständige Prüfung der letzten 30 Tage. Bei einer doppelten Hauptüberschrift kann eine neue vollständige Prüfung die Aufgabe auch nach Ablauf der alten Seitendetails schließen. Sie muss die betroffene Seite und die Vergleichsseite geprüft haben.
- Langsame und sehr langsame Antworten brauchen eine zweite Messung. Bei wechselnder Trefferzahl müssen beide Listen beide Positionen abdecken. Fehlt die Seite in einer kürzeren Liste, bleibt das Ergebnis offen.
- Bei Marktchancen mit Search Console brauchst du für Suchbegriff und Seite mindestens 30 Einblendungen und eine Position von 4 bis 20. Bis Platz 10 zählt nur ein Treffer mit Klicks. Direkt gemeldete Summen reichen auch bei einem Teilabruf, wenn alle benötigten Zeilen und für die Nachprüfung auch die Vergleichswerte vorliegen.

Nach dem Update prüft das Action Center die bestehenden Websites einmal in kleinen Gruppen. Aufgaben, an denen du oder ein Agent schon arbeitet, bleiben dabei unverändert.

Entfällt der Grund für eine Aufgabe, an der schon jemand arbeitet, fragt ihre Karte **Nicht mehr nötig?**. Mit **Behalten** bleibt sie im Plan, mit **Ablegen** verlässt sie ihn. Entfällt der Grund für eine unberührte Aufgabe, bleibt sie als **Nicht mehr nötig** im Verlauf. Das zählt nicht als Erfolg.

Bei einer geplanten Website-Prüfung siehst du vor dem Speichern, wie viele Läufe im Monat anfallen und wie viele erlaubt sind. Wähle bei Bedarf größere Abstände oder pausiere einen anderen Plan. Gesperrte Läufe erkennst du am Zeitplan. Verweigert eine fremde Website die Prüfung eines Links, gilt er als nicht prüfbar.

## Falschen Befund melden

Wähle beim Entfernen einer Aufgabe **Stimmt nicht** und nenne den Grund. Bei gleicher Seite, gleichem Inhalt und gleicher Regel bleibt der Befund für neue Aufgaben aus Audit, Inhalt und Rankings ausgeblendet. Ändert sich der Inhalt oder die Regel, kann er wiederkommen. Das Messergebnis bleibt erhalten. Hol die Aufgabe zurück, um die Entscheidung aufzuheben.

Wenn du die Website verwaltest und Schreibrecht für `actions` hast, nutze `actions_save` mit `{"action":"update","taskId":"42","wrongFinding":"Die Überschrift ist beabsichtigt."}` oder sende nur `{"wrongFinding":"Die Überschrift ist beabsichtigt."}` an `PATCH /tasks/42`. Mit `action: restore` oder `POST /tasks/42/restore` holst du die Aufgabe zurück.

## Geänderte Texte prüfen

Reiche das Ergebnis mit `actions_work` und `action: submit` oder `POST /tasks/{taskId}/results` ein. Die Prüfung steht unter `content`. Nur Widersprüche zu bestätigten Angaben führen zu `review`. Zahlen ohne Quellenlink stehen unter `unproven` und hindern dich nicht an der Freigabe. `clear` heißt, dass kein Widerspruch gefunden wurde. `unchecked` nennt den Grund, etwa `no_facts` für fehlende bestätigte Angaben, `disabled` für ausgeschaltetes Wissen oder `no_right` für fehlenden Zugriff. Ein Programm kann sein Ergebnis zurückziehen, korrigieren und erneut einreichen. Nur eine angemeldete Person darf trotz Widerspruch freigeben.

Öffnest du **Freigeben**, vergleicht Crawl Foundry die Fassung noch einmal mit deinem Wissen, mit und ohne GitHub. Ohne Widerspruch genügt ein Klick. Bei einem Widerspruch siehst du zu jeder Stelle, was im Text und was im Wissen steht. Mit **Zurück an den Agenten** schreibt Crawl Foundry die Stellen in eine Anweisung, die du vor dem Senden ändern kannst. Das bisherige Ergebnis bleibt als **Zurückgegeben** lesbar, freigeben kannst du erst das nächste. Die Aufgabe ist wieder offen, und der nächste Lauf bekommt deine Anweisung. Ein bezahlter Lauf startet nur, wenn du **Agent starten** wählst oder dein Zeitplan ihn vorsieht. **Trotzdem freigeben** übergeht die Warnung. Mit GitHub nennt der Knopf, was danach passiert, zum Beispiel **Trotzdem live stellen** oder **Trotzdem Pull Request öffnen**.

Die Prüfung gilt ohne GitHub zehn Minuten. Ist sie abgelaufen oder hat sich Text oder Wissen geändert, klickst du auf **Erneut prüfen**. Das kostet nichts und startet keinen Agenten. Nur eine Person mit Freigaberecht darf die Warnung übergehen, Programme dürfen das nicht. Der Verlauf der Aufgabe zeigt, wer das wann getan hat.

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

Bei `create` ist `subject` optional. Erlaubt sind 2 bis 20 Kleinbuchstaben von `a` bis `z`, ein Doppelpunkt und 1 bis 200 Zeichen ohne Leerraum. Ein Beispiel ist `astra:grills-404`.

`actions_list` mit `view: mine` zeigt deine übernommenen Aufgaben. Nutze in `actions_get` für eine Aufgabe `view: brief` und `taskId`, für das Projekt `view: project`. Erlaubte Dateien einer übernommenen Aufgabe liest du mit `view: contents`, `taskId`, `base` und `paths`.

Erkennt Crawl Foundry die Bauart des Projekts, siehst du sie mit `view: project` und `GET /repository` unter `projectHint`. Dort steht auch der Dateiname als Beleg.

Entfernen läuft über `items_delete` mit `actions.task` oder `actions.agent`. Beides liegt 30 Tage im Papierkorb. Eine Verbindung legt höchstens 10 neue Aufgaben in vier Stunden an.

`suggestions` nennt auch nicht erreichbare Seiten und Seiten ohne Titel aus dem neuesten Audit. Eine Aufgabe aus einem Audit-Befund bekommt einen verständlichen Titel in der Sprache der Website.

Für die Wirkung zählt der Tag, an dem die Änderung live ging, in UTC. Überschneiden sich Messungen derselben Seite, zählt für die Summe die kleinste relative Änderung. Die Auswahl gilt für jeden Vergleichszeitraum getrennt. Nur vollständige Messungen mit zweimal 28 Tagen zählen.

Darf deine Verbindung für Aufgaben nichts kaufen, bleiben das Budget neuer Agenten und die Kosten in Dateien zur Wirkung auch bei kostenloser Arbeit leer. In JSON steht dann `null`.

Dasselbe Thema bleibt eine Aufgabe. Ist sie erledigt, öffnet `measuredAt` die nächste: wenn die Daten dazu nach der Änderung gelesen wurden und die Wirkung gemessen ist oder 28 Tage vorbei sind. Die neue Aufgabe nennt die frühere unter `previous`. Was du entfernt hast, bleibt entfernt.

`agents_list` zeigt dir in der Teamansicht und mit `view: readiness` die Felder `payer`, `ready` und `reason`. Der Zahler ist `wallet` für das Cloud-Guthaben, `connect` für Connect, `supplier` für den eigenen Schlüssel oder `null` auf deinem eigenen Computer. Beim Cloud-Guthaben erhält die Verbindung `ready: false` und `reason: start_forbidden`. Bitte eine angemeldete Person, die Aufgabe zu öffnen, den Preis zu prüfen und den Lauf zu starten. Das gilt auch mit Mandat.

Nur als angemeldeter Betreiber siehst du bei Agentenläufen und in den Hinweisen im Aktivitätsprotokoll den genauen Grund für Probleme mit dem Anbieterkonto. Als Inhaber oder Administrator ohne diese Rolle siehst du `payer`. Auch Verbindungen des Betreibers erhalten über `runs_get` und `GET /runs` nur `payer`.

Mit `actions_reconcile` oder `POST /changes/{taskId}/reconcile` prüfst du den Stand einer Veröffentlichung. Ohne eingerichtete GitHub-Anbindung erhältst du `not_configured`. Nur eine Person darf die Änderung freigeben und zusammenführen.

Mit `run` für `actions` und einer Verbindung für alle Websites ohne Ausnahmen kannst du den gemeinsamen Zeitplan anhalten. Nutze `actions_organization_run` oder `POST /api/v1/organizations/{organizationId}/agents/schedule/pause` mit der aktuellen `revision`. Nur eine Person kann den Zeitplan wieder aktivieren oder das Budget erhöhen.

Stützt sich eine Aufgabe auf gekaufte Daten, die nur in der App gezeigt werden dürfen, fehlt der Befund und `missing` nennt den Grund `not_shared`.

Für Handstarts und geplante Läufe gilt dieselbe Grenze. Beobachter dürfen je Lauf höchstens 3 € ausgeben, andere Rollen 5 €. Niedrigere Grenzen gelten weiter. Bei einer Budgetpause (`pausedBy` gleich `budget`) macht der Agent zum nächsten Monatsanfang nach Weltzeit weiter. `budgetPauseUntil` nennt den Zeitpunkt in Weltzeit. Wenn du Agenten verwaltest, kannst du das Monatsbudget vorher in der Aktionsspalte über **Budget ändern** erhöhen. Pausierst du selbst (`user`), bleibt die Pause bestehen. Archivierst du eine Website oder Organisation, bleibt auch eine Budgetpause bestehen. Nach dem Wiederherstellen musst du den Agenten selbst wieder starten.

Für eine Datei mit Aufgaben oder ihrer Wirkung nutze `actions_site_read` mit `view: tasks_export` oder `view: impact_export`. Mit `actions_site_delete` löschst du eine Aufgabe über `action: delete` oder mehrere über `action: bulk_delete`. Einen Agenten löschst du mit `actions_organization_delete`.

### Einstellungen und Kosten für Agenten

In der Organisation listet `agents_list` mit `view: team` die Agenten auf. `view: readiness` prüft die Einrichtung über `GET /agents/readiness`.

Auf der Website braucht `agents_adjust` das Recht `run` für `actions`. Mit `action: cap` und `monthlyCents` senkst du die Grenze (`PUT /agents/monthly-limit`). Mit `action: settings` und `agentId` wählst du ein erlaubtes `model` oder verringerst die Häufigkeit in `pace` (`PATCH /agents/{agentId}/settings`).

Wo Agentenkäufe freigeschaltet sind, zeigt `actions_site_buy` mit `taskId` die Vorschau zu `POST /tasks/{taskId}/start/preview`. Dafür brauchst du `buy`. Prüfe Zahler, Höchstpreis, Budget und Ablauf. `purchases_confirm` braucht die gespeicherte `previewId`, `run` und ein passendes Mandat des Inhabers. Nur eine angemeldete Person kann einen Lauf aus dem Cloud-Guthaben starten.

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

Mit `actions_site_read` und `view: runs` siehst du die Agentenläufe. Für einen Lauf wähle `view: run` und `runId`. Mit `actions_site_run` und `runId` stoppst du ihn vor dem nächsten Schritt. Dafür brauchst du das Recht `run`. Der bisherige Verbrauch wird abgerechnet.

Unter `/api/v1/organizations/{organizationId}`: `GET` und `POST /agents`, `GET`, `PATCH` und `DELETE /agents/{agentId}`, `GET /agents/schedule`, `/agent-models` und `/agent-runs`.

Mit `content_comparison_task` und `id`, `topic` legst du eine Aufgabe an. Du brauchst Schreibrechte für Content und Aufgaben. [Content-Vergleiche mit MCP und API](mcp-content.md)
