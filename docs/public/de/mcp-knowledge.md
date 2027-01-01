# Wissen über MCP und API

Im Wissen steht, was über einen Kunden gilt: Marke, Angebot, Zielgruppe, Ziele, Regeln, Fakten und Entscheidungen. Ein [verbundenes Programm](mcp.md) liest es vor der Arbeit und ergänzt, was es erfährt. Eine Person bestätigt neue Einträge in der App. Programme und Briefings lesen nur bestätigte Einträge.

Mit `knowledge_get` und `view: analysis` siehst du unter `run.unreadable` und `completed.unreadable` bis zu 20 übersprungene Seiten je Lauf. Zu jedem angefragten Pfad (`path`) steht der Grund (`reason`), etwa `redirect` für eine Weiterleitung, `robots` für eine Sperre durch robots.txt oder `no_text` für zu wenig lesbaren Text. Bei `null` ist der Grund unbekannt. `skipped` zählt alle übersprungenen Seiten, auch bei älteren Läufen ohne Liste.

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

Für neue Notizen nutzt du `knowledge_save` mit `action: add` und `documents`. Die Vorschau zeigt dir, ob du Firmentexte oder Website-Auswertungen aus dem Cloud-Guthaben bezahlen kannst. Ohne Kaufrecht sind `maximumCents` und `chargedCents` bei `run` und `completed` jeweils `null`.

Solange es weder ein Firmenprofil noch einen offenen Profilvorschlag gibt, zeigt dir `knowledge_site_buy` oder `POST /knowledge/brief/preview` den Preis für einen Firmentext. Andernfalls erhältst du `conflict`. Du brauchst das Kaufrecht für Wissen. Bestellen darf das Programm nur mit passendem Mandat des Inhabers.

## Website auswerten

Mit `knowledge_get` und `view: statements` liest du bestätigte Aussagen mit Belegen. Mit `knowledge_save` und `action: propose` schlägst du sie vor. Schick unter `items` je Aussage `area`, `text`, `page` und `quote`. Als Seite nimmst du einen Pfad der Website oder null. In der Antwort sagt `readAt`, wann eine Auswertung die Seite gelesen hat, `outdated`, dass das Zitat dort nicht mehr steht, und `shortened`, dass `view: document` den Rest eines langen Textes hat. Bei einer Antwort steht die Frage in `title`. Nur eine Person mit Schreibrecht kann Vorschläge in der App bestätigen, ändern oder ablehnen. Für Änderungen am Firmenprofil brauchst du Verwaltungsrechte.

Für `knowledge_preview` brauchst du `buy` für Wissen. Die Vorschau zeigt Zahler, Höchstpreis und Anfragen mit je bis zu zehn Seiten. Unter `choices` siehst du Seitenzahlen und Höchstpreise für `company`, `offer`, `guide` und `other`. Mit `groups` wählst du Gruppen aus. Ohne Auswahl zählen alle. Mehrere Gruppen können sich eine Anfrage teilen und so zusammen weniger kosten. Dein eigener Anbieter rechnet in US-Dollar ab. Bei `no_audit` starte einen Site Audit. Bei `no_pages` wähle Seiten mit lesbarem Text. Bei `setup` bitte den Betreiber um einen KI-Zugang. Erst `purchases_confirm` mit `previewId` startet die kostenpflichtige Auswertung im Budget oder nach Einzelfreigabe.

Mit `knowledge_get` und `view: analysis` siehst du den Fortschritt. `completed` ist die letzte Auswertung, die alle Seiten geschafft hat. In `knowledge_preview` wählst du mit `pages` eine ganze Zahl von 10 bis 500. Ohne Angabe sind es 100. Seiten ohne bisheriges Ergebnis kommen zuerst. Grundlage ist die letzte Prüfung, ohne Rechtstexte, Warenkorb, Suche und Anmeldung. Unveränderte Seiten kosten nichts. Crawl Foundry verwirft den Seitentext und prüft jedes Zitat am Original. Vergleiche vor der Bestätigung, ob das Zitat die Aussage trägt. Eine erneute Auswertung lässt Bestätigtes stehen und überspringt Abgelehntes. Ein Abbruch stoppt weitere Aufrufe, bezahlte Vorschläge bleiben. Bereits gesendete Aufrufe können noch Kosten verursachen. Fehlt der Beleg für die Abrechnung, endet der Auftrag ohne erneuten Aufruf.

Eine geänderte Aussage bleibt auch als offener Vorschlag erhalten. Du siehst „von dir geändert“ oder „bearbeitet“. In der App steht `edit` für `mine` oder `other`. Programme sehen bei einer Änderung nur `other`. Ohne bekannte Änderung ist der Wert leer. Prüfe, ob das ursprüngliche Zitat noch passt.

Analyse und Kurzfassung verwenden die häufigste Sprache der ausgewählten Seiten. Fehlt sie, zählt die Sprache des Website-Markts, zuletzt die Sprache der Oberfläche oder die mitgegebene Sprache.

Pro Seite zählen etwa die ersten 5.500 Zeichen. Fehlt auf allen Seiten lesbarer Text, prüfe, ob ein Browser die Inhalte erst anzeigen muss. Bei der nächsten Auswertung entfallen unbearbeitete offene Vorschläge, deren Zitat verschwunden ist. Meldet die letzte Website-Prüfung eine Weiterleitung oder eine fehlende Seite, siehst du einen Hinweis am bestätigten Eintrag. Das gilt auch, wenn die Auswertung alle unveränderten Seiten wiederverwendet. Bei einer Weiterleitung betrifft der Hinweis die ursprüngliche Adresse. Abgelaufene Einträge bleiben sichtbar und zählen nicht mehr als bestätigt. Nach einem Abbruch siehst du gelesene Seiten, neue Aussagen und Kosten, bis du den Hinweis schließt.

Im Briefing siehst du zuerst dein Profil. Den übrigen Platz teilen sich Regeln und Ton mit passenden Fakten. Bei der Textprüfung haben Regeln und Ton Vorrang.

Beim eingebauten Agenten zeigt `company_profile` zuerst Profil und Ziele. Danach folgen bestätigte Notizen, allen voran die Regeln. Bei langen Wortlisten gibst du `nextWordOffset` als `wordOffset` an, bis der Wert null ist. Steht `notesTruncated` auf `true`, blätterst du mit dem Wert von `nextOffset` als `offset` weiter. Bei 0 beginnt die nächste Seite mit der ersten Notiz. Mit `query` suchst du in den Notizen. Mit `id` und `part` liest du lange Notizen vollständig.

Das bestätigte Profil kann unter `words` bis zu 100 Paare enthalten, etwa `{"avoid":"billig","use":"preiswert"}`. Jeder Ausdruck darf bis zu 80 Zeichen haben. Mit `use: null` lässt du den Ersatz offen. Ältere Profile ohne Liste haben keine Vorgaben. Mit `knowledge_get` liest du die Liste im Profil oder im Briefing mit `includeProfile`. Für eingebaute Agenten liefert sie `company_profile`. Schick mit `knowledge_save` und `action: profile` die ganze Liste und `sources`. Eine leere Liste schlägt vor, die Vorgaben zu entfernen. Erst eine Person bestätigt die Änderung.

Mit `knowledge_site_read` und `view: export_text` erhältst du den Text, mit `export` eine Datei. Mit `knowledge_site_delete` löschst du ein Dokument. Bei `knowledge_site_write` wählst du `action: document_restore` zum Wiederherstellen oder `profile_change` zum Ändern des Profils.

## REST-Pfade

Diese Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                     | Inhalt                                                   |
| ------------------------------------------------------------------------ | -------------------------------------------------------- |
| `GET` und `POST /documents`, `GET` und `PATCH /documents/{documentId}`   | Einträge finden, anlegen, lesen und ändern               |
| `POST /documents/bulk`                                                   | Mehrere Einträge auf einmal ändern                       |
| `POST /documents/briefing`                                               | Bis zu 25 Einträge in einer Antwort                      |
| `POST /documents/import`, `/documents/import/file`                       | Eine Seite oder eine Datei übernehmen                    |
| `POST /documents/read-source`                                            | Öffentliche Seite oder Datei vor dem Speichern lesen     |
| `DELETE /documents/{documentId}`, `POST /documents/{documentId}/restore` | 30 Tage Papierkorb und zurück                            |
| `GET /documents/export`, `/documents/export/text`                        | Einträge als Datei oder als ein Markdown- oder JSON-Text |
| `GET`, `POST` und `PATCH /company-profile`                               | Firmenprofil lesen oder vorschlagen                      |
| `GET` und `POST /knowledge/statements`                                   | Bestätigtes lesen oder Aussagen vorschlagen              |
| `POST /knowledge/analysis/preview`, `GET /knowledge/analysis`            | Preis vorab ansehen oder Fortschritt lesen               |
| `POST /knowledge/entries`                                                | Ein kurzer Eintrag wie mit `project_remember`            |

Mit `seo_knowledge`, `view: chapter`, `topic` und `chapter` liest du ein Kapitel. Die Namen findest du mit `view: topics` und `view: topic`. Über REST beginnst du mit `GET /api/v1/knowledge/topics`. Unter `/api/v1/knowledge` folgen `/topics/{topic}` und `/topics/{topic}/chapters/{chapter}`. Dort findest du auch `/search`, `/rules`, `/rules/{ruleId}`, `/skills` und `/skills/{skill}`.

## Eine Datei senden

Prüfe den Text vor dem Speichern mit `knowledge_save` und `action=read_source` oder `POST /documents/read-source`. Sende in `documentSource` entweder `url` oder die Dateifelder `name` und `base64`. Zum Speichern einer Datei nutze `knowledge_site_write` mit `action=import_file` oder `POST /documents/import/file`. Sende `name` und `base64` dann direkt. Möglich sind TXT, Markdown, DOCX und PDF. Die ganze Anfrage darf mit Base64 und JSON bis zu 1 MiB groß sein. Crawl Foundry behält den Text und verwirft die Datei.

In 60 Sekunden kannst du über alle Organisationen hinweg bis zu sechs Dateien oder HTML-Ordner importieren. Jeder Ordner zählt einmal. Auch für die gesamte Organisation gilt diese Grenze. Webadressen zählen nicht mit.

Die App hat fünf Sekunden zum Einlesen jeder Datei. Ist der Import ausgelastet, versuche es nach fünf Sekunden erneut. Der abgelehnte Versuch zählt nicht mit.

Dauert das Lesen länger als fünf Sekunden oder braucht es zu viel Speicher, bekommst du `too_large`. Schick einen kürzeren Abschnitt oder reinen Text. Prüfe bei `invalid_request` die Datei. Bitte bei `unavailable` den Betreiber, die Installation zu prüfen.
