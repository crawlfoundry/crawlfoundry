# Wissen über MCP und API

Im Wissen steht, was über einen Kunden gilt: Marke, Angebot, Zielgruppe, Ziele, Regeln, Fakten und Entscheidungen. Ein [verbundenes Programm](mcp.md) liest es vor der Arbeit und ergänzt, was es erfährt. Eine Person bestätigt neue Einträge in der App. Programme und Briefings lesen nur bestätigte Einträge.

## So fragst du

- „Was wissen wir über den Versand und ist das bestätigt?“
- „Merk dir, dass wir Kunden ab Januar duzen.“
- „Lies unsere Über-uns-Seite und entwirf das Firmenprofil.“

## Werkzeuge

| Werkzeug           | Was es tut                                                                                                                | Recht   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------- |
| `knowledge_get`    | Findet Einträge nach Wörtern, Art und Stand, liest einen im Wortlaut oder bis zu 25 auf einmal, oder das Firmenprofil     | `read`  |
| `knowledge_save`   | Legt Einträge an, ändert sie oder übernimmt eine öffentliche Webseite. `profile` schlägt ein Firmenprofil mit Quellen vor | `write` |
| `project_remember` | Speichert eine kurze Entscheidung, ein Ziel, eine Regel oder einen Fakt                                                   | `write` |
| `seo_knowledge`    | Die eingebauten SEO-Regeln mit Quellen und Schritt-für-Schritt-Anleitungen, für jede Website gleich                       | `read`  |

`seo_knowledge` nennt zu jedem Text Herkunft und Lizenz: die Sammlung SEO Evidence Skills unter CC BY 4.0 oder Crawl Foundry unter AGPL-3.0 für die [eigenen Anleitungen](mcp-displays.md#anleitungen).

`project_remember` unterscheidet vier Arten. Eine Regel gilt für alle künftigen Arbeiten, etwa die Anrede. Eine Entscheidung hat einen Fall geklärt, mit ihrem Grund. Ein Ziel sagt, was erreicht werden soll, ein Fakt, wie etwas ist.

Ein neuer Text ersetzt den alten. Ein Programm liest den Eintrag deshalb vorher und schickt seine `version` mit. War jemand anderes schneller, wird die Änderung abgelehnt.

Auch das erste Firmenprofil eines Programms muss eine Person bestätigen.

## Website auswerten

Mit `knowledge_get` und `view: statements` liest du bestätigte Aussagen mit Belegen. Mit `knowledge_save` und `action: propose` schlägst du sie vor. Schick unter `items` je Aussage `area`, `text`, `page` und `quote`. Als Seite nimmst du einen Pfad der Website oder null. In der Antwort sagt `readAt`, wann eine Auswertung die Seite gelesen hat, `outdated`, dass das Zitat dort nicht mehr steht, und `shortened`, dass `view: document` den Rest eines langen Textes hat. Bei einer Antwort steht die Frage in `title`. Nur eine Person mit Schreibrecht kann Vorschläge in der App bestätigen, ändern oder ablehnen. Für Änderungen am Firmenprofil brauchst du Verwaltungsrechte.

`knowledge_preview` braucht das Kaufrecht für Wissen. Du siehst, wer zahlt, wie viele Anfragen mit je bis zu zehn Seiten anstehen und was es höchstens kostet. `choices` nennt die Seitengruppen `company`, `offer`, `guide` und `other`, je mit Seitenzahl und Höchstpreis. Mit `groups` wählst du davon aus. Ohne Auswahl werden alle gelesen. Mehrere Gruppen zusammen können weniger kosten als einzeln, weil sie sich eine Anfrage teilen. Beim eigenen Zugang rechnet der Anbieter in US-Dollar ab, beim Guthaben zählt der Eurobetrag. Bei `no_audit` prüfe zuerst die Website. Bei `no_pages` gibt es in deiner Auswahl keine lesbare Seite. Bei `setup` bitte den Betreiber, den KI-Zugang einzurichten. Erst `purchases_confirm` mit der Nummer der Vorschau startet die kostenpflichtige Auswertung im Rahmen des Budgets oder nach Freigabe.

Mit `knowledge_get` und `view: analysis` siehst du den Fortschritt. `completed` ist die letzte Auswertung, die alle Seiten geschafft hat. Jeder Auftrag liest bis zu 100 wichtige Seiten der letzten Prüfung, ohne Rechtstexte, Warenkorb, Suche und Anmeldung. Unveränderte Seiten kosten nichts. Crawl Foundry verwirft den Seitentext und prüft jedes Zitat am Original. Vergleiche vor der Bestätigung, ob das Zitat die Aussage trägt. Eine erneute Auswertung lässt Bestätigtes stehen und überspringt Abgelehntes. Ein Abbruch stoppt weitere Aufrufe, bezahlte Vorschläge bleiben. Bereits gesendete Aufrufe können noch Kosten verursachen. Fehlt der Beleg für die Abrechnung, endet der Auftrag ohne erneuten Aufruf.

## REST-Pfade

Diese Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                     | Inhalt                                                   |
| ------------------------------------------------------------------------ | -------------------------------------------------------- |
| `GET` und `POST /documents`, `GET` und `PATCH /documents/{documentId}`   | Einträge finden, anlegen, lesen und ändern               |
| `POST /documents/bulk`                                                   | Mehrere Einträge auf einmal ändern                       |
| `POST /documents/briefing`                                               | Bis zu 25 Einträge in einer Antwort                      |
| `POST /documents/import`, `/documents/import/file`                       | Eine Seite oder eine Datei übernehmen                    |
| `DELETE /documents/{documentId}`, `POST /documents/{documentId}/restore` | 30 Tage Papierkorb und zurück                            |
| `GET /documents/export`, `/documents/export/text`                        | Einträge als Datei oder als ein Markdown- oder JSON-Text |
| `GET`, `POST` und `PATCH /company-profile`                               | Firmenprofil lesen oder vorschlagen                      |
| `GET` und `POST /knowledge/statements`                                   | Bestätigtes lesen oder Aussagen vorschlagen              |
| `POST /knowledge/analysis/preview`, `GET /knowledge/analysis`            | Preis vorab ansehen oder Fortschritt lesen               |
| `POST /knowledge/entries`                                                | Ein kurzer Eintrag wie mit `project_remember`            |

Das eingebaute SEO-Wissen steht unter `/api/v1/knowledge`, zum Beispiel `/rules`, `/search` und `/skills`.

## Eine Datei senden

Dateien nimmt nur die REST-API an: txt, md, docx und pdf bis etwa 700 KB, in Base64. Crawl Foundry behält den Text, nicht die Datei. Über MCP liest ein Programm die Datei selbst und schickt ihren Text mit `knowledge_save`.
