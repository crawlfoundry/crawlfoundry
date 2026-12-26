# Wissen über MCP und API

Im Wissen steht, was über einen Kunden gilt: Marke, Angebot, Zielgruppe, Ziele, Regeln, Fakten und Entscheidungen. Ein [verbundenes Programm](mcp.md) liest es vor der Arbeit und ergänzt, was es erfährt. Eine Person bestätigt neue Einträge in der App. Bis dahin steht `reviewed` auf `false` und kein Programm sollte sie als Fakten behandeln.

## So fragst du

- „Was wissen wir über den Versand und ist das bestätigt?“
- „Merk dir, dass wir Kunden ab Januar duzen.“
- „Lies unsere Über-uns-Seite und entwirf das Firmenprofil.“

## Werkzeuge

| Werkzeug           | Was es tut                                                                                                                                           | Recht   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `knowledge_get`    | Findet Einträge nach Wörtern, Art und Stand, liest einen im Wortlaut oder bis zu 25 auf einmal, oder das Firmenprofil                                | `read`  |
| `knowledge_save`   | Legt Einträge an, ändert sie oder übernimmt eine öffentliche Webseite. `profile` legt das Firmenprofil an oder schlägt eine Änderung mit Quellen vor | `write` |
| `project_remember` | Speichert eine kurze Entscheidung, ein Ziel, eine Regel oder einen Fakt                                                                              | `write` |
| `seo_knowledge`    | Die eingebauten SEO-Regeln mit Quellen und Schritt-für-Schritt-Anleitungen, für jede Website gleich                                                  | `read`  |

`seo_knowledge` nennt zu jedem Text Herkunft und Lizenz: die Sammlung SEO Evidence Skills unter CC BY 4.0 oder Crawl Foundry unter AGPL-3.0 für die [eigenen Anleitungen](mcp-displays.md#anleitungen).

`project_remember` unterscheidet vier Arten. Eine Regel gilt für alle künftigen Arbeiten, etwa die Anrede. Eine Entscheidung hat einen Fall geklärt, mit ihrem Grund. Ein Ziel sagt, was erreicht werden soll, ein Fakt, wie etwas ist.

Ein neuer Text ersetzt den alten. Ein Programm liest den Eintrag deshalb vorher und schickt seine `version` mit. War jemand anderes schneller, wird die Änderung abgelehnt.

Das erste Firmenprofil gilt sofort. Jede spätere Änderung ist ein Vorschlag. Eine Person bestätigt ihn oder lehnt ihn ab, im Action Center oder unter **Wissen**.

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
| `GET`, `POST` und `PATCH /company-profile`                               | Firmenprofil lesen, anlegen und ändern                   |
| `POST /knowledge/entries`                                                | Ein kurzer Eintrag wie mit `project_remember`            |

Das eingebaute SEO-Wissen steht unter `/api/v1/knowledge`, zum Beispiel `/rules`, `/search` und `/skills`.

## Eine Datei senden

Dateien nimmt nur die REST-API an: txt, md, docx und pdf bis etwa 700 KB, in Base64. Crawl Foundry behält den Text, nicht die Datei. Über MCP liest ein Programm die Datei selbst und schickt ihren Text mit `knowledge_save`.
