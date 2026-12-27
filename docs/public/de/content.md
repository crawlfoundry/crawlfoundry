# Sehen, welche Seiten sich lohnen

Wähle die Website und öffne **Content**. Der Bereich liest die neueste Prüfung, die Search Console und deine gespeicherten Keywords. Du brauchst dafür weder KI noch eine bezahlte Abfrage, und deine Website wird nicht besucht.

## Bewertung von Inhalten

Jede Seite der neuesten Prüfung bekommt eine Bewertung von 0 bis 100, in der App und über [API und MCP](mcp-content.md). Dafür brauchst du weder einen weiteren Abruf noch KI. Jede Prüfung behält je Seite einen kurzen Rest für den Verlauf. Nur die neueste behält Gliederung, häufige Wörter und die Stelle des schwersten Absatzes. Den Text selbst behält die Prüfung nie.

| Teil          | Gewicht | Was zählt                                                                                                                                                                                                                                                                                                                               |
| ------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Themen        | 30      | Anteil der Wörter aus deinen eigenen Suchanfragen, die im Titel oder unter den häufigen Wörtern der Seite stehen. Bis zu fünf Suchanfragen mit mindestens 10 Impressionen zählen. Endungen und zusammengesetzte Wörter zählen mit, Wörter unter vier Buchstaben bleiben außen vor.                                                      |
| Suchabsicht   | 15      | Anteil der Impressionen, deren Suchanfrage zur Auszeichnung als Angebot oder Artikel passt. Nötig sind eine eindeutige Auszeichnung dieser Seite und eindeutige Kauf- oder Informationsanfragen für mindestens die Hälfte der Impressionen. Eine Dienstleistung, die auf den meisten Seiten der Website ausgezeichnet ist, zählt nicht. |
| Aufbau        | 15      | Die Hälfte für genau eine Hauptüberschrift, die Hälfte für eine Zwischenüberschrift je 300 Wörter.                                                                                                                                                                                                                                      |
| Lesbarkeit    | 10      | Wörter je Satz plus Prozentanteil der Wörter mit mehr als sechs Buchstaben (LIX). Über 50 auf Deutsch und 40 auf Englisch kostet jede Einheit drei Prozentpunkte. Gezählt wird im Fließtext ab 100 Wörtern.                                                                                                                             |
| Aktualität    | 10      | Volle Punktzahl bis 180 Tage nach der letzten Änderung, danach in 365 Tagen bis auf null.                                                                                                                                                                                                                                               |
| Interne Links | 10      | Volle Punktzahl ab drei anderen Seiten, die aus ihrem Inhalt hierher verlinken. Nötig ist eine vollständige Prüfung. Die Startseite bleibt außen vor.                                                                                                                                                                                   |
| Belege        | 10      | Anteil der Absätze mit Statistiken oder Studien, die eine Quelle nennen, als Link auf eine andere Website, als Fußnote oder in Worten. Preise, Jahreszahlen und Telefonnummern sind keine solchen Aussagen.                                                                                                                             |

Jeder Teil nennt, was gefunden und was erwartet wurde. Ein Teil ohne Messung bleibt leer, nennt den Grund und kostet nichts. Die gewichtete Summe wird durch das gemessene Gewicht geteilt. Unter 60 gemessenen Gewichtspunkten ist die Bewertung vorläufig.

Die nächsten Schritte nennen die Punkte, die jeder bringen kann. Die Schritte eines Teils ergeben zusammen genau das, was ihm fehlt.

Diese Seiten haben keine Bewertung, weil sie in die Irre führen würde. `unscored` nennt den Grund.

- Sie sind von der Suche ausgeschlossen.
- Sie sind Rechtstexte wie das Impressum.
- Sie sind Kontakt-, Warenkorb-, Kassen-, Konto- oder Suchseiten.
- Sie haben weniger als 120 Wörter.

Auch eine Seite, die die Prüfung nicht lesen konnte, hat keine Bewertung. Solange Google sie zeigt, bleibt sie in der Liste. So fällt dir eine tote Adresse auf.

Die erste Prüfung kann nicht wissen, wann ein Text entstanden ist. `changedAt` ist die Prüfung, die zuerst einen anderen Text vorfand. Bis dahin sagt `unchangedSince`, seit wann der Text mindestens gleich ist. Die Aktualität zählt das ab 180 Tagen.

Der Verlauf nutzt für alle Prüfungen dieselben Suchanfragen, eine Änderung kommt also von der Seite. Eine Differenz braucht gleiche Regeln und gleiche gemessene Teile. Die Nachprüfung einzelner Seiten, ein ausgewählter Export oder eine abgebrochene Prüfung ersetzt nie die Prüfung der ganzen Website.

Mögliche Klicks sind eine Schätzung zusätzlicher Klicks. Sie ergeben sich aus den Impressionen der Seite mal deiner eigenen Klickrate auf besseren Plätzen der ersten Seite, abzüglich der vorhandenen Klicks. `basis` nennt diese Rate und ihre Impressionen. Bei weniger als 100 Impressionen dort bleibt die Schätzung leer. Die Startseite zählt nicht mit, weil Menschen sie über deinen Namen finden. Die Schätzung zählt getrennt von der Bewertung, und keine von beiden verspricht eine Platzierung.

## Eine Seite auswählen

**Chancen** beginnt mit den Seiten, bei denen sich Arbeit lohnt. **Alle Seiten** zeigt auch die übrigen, darunter solche, die nur Google kennt. Die sechs Gründe über der Liste sind Filter. Eine Seite steht nur unter ihrem stärksten Grund.

| Grund            | Wann er gilt                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| Verliert Klicks  | Mindestens 20 % und fünf Klicks weniger als in den drei Monaten davor oder eine deutlich schlechtere Position |
| Kurz vor Seite 1 | Mittlere Position über 10 und bis 20                                                                          |
| Veraltet         | Der Text ist seit mindestens einem Jahr gleich                                                                |
| Überschneidung   | Google zeigt mehrere deiner Seiten für dieselbe Suche                                                         |
| Zu dünn          | Wenig Text                                                                                                    |
| Seite fehlt      | Ein gespeichertes Keyword, zu dem keine deiner Seiten passt                                                   |

Sortiere nach jeder Spalte oder wechsle zur **Karte**. Sie zeigt Bewertung und mögliche Klicks auf einen Blick. Ein Klick auf eine Zeile öffnet die Einzelheiten neben der Liste. Ein Strich heißt, dass ein Wert unbekannt ist. Fahre darüber und du liest, warum.

Wähle Seiten aus und übernimm sie in die Planung. Für jede Seite mit offenen Schritten entsteht eine kostenlose Aufgabe im Action Center. Bestehende Aufgaben zählen getrennt. Nur Seiten mit Fehlern bleiben ausgewählt. **So lassen** nimmt eine Seite aus der Liste, bis du sie zurückholst. Du findest sie unter **Alle Seiten**.

Vor der ersten Prüfung siehst du die Seiten, die Google kennt. Die Prüfung ergänzt Bewertung und nächste Schritte.

## Eine Seite verbessern

1. **Bewertung** zeigt die sieben Teile. Wähle einen und du siehst, was gefunden und was erwartet wurde. Die nächsten Schritte nennen die Punkte, die jeder bringen kann. Hake an, was du willst.
2. **Themen vergleichen** liest die ersten zehn Treffer zur stärksten Suche der Seite und zeigt, welche Themen dort stehen und bei dir fehlen. Der Höchstpreis steht am Knopf. Gespeicherte Ergebnisse sind kostenlos.
3. **Agent beauftragen** macht aus den gewählten Schritten eine Aufgabe und zeigt den Höchstbetrag vor dem Start. Eine Bestätigung genügt. Für deinen eigenen Agenten kopierst du den Auftrag kostenlos.
4. **Suchanfragen** zeigt, wofür Google die Seite anzeigt und ob der Text darauf antwortet. Ein Strich bedeutet, dass sich die Wörter nicht prüfen ließen. Diese Anfragen zählen in beiden Summen nicht mit. Klicke eine an und du siehst, wie oft Google andere deiner Seiten für dieselbe Suche zeigt. **Suchchance einplanen** hält die Zahlen als Beleg in einem Arbeitspaket fest. Den Knopf siehst du nur bei einem aktuellen, belegbaren Verlust.
5. **Verlauf** zeigt die Klicks je Woche, die Teile der Bewertung davor und heute und was sich seit der Prüfung davor geändert hat. Die Summe enthält auch die erste angebrochene Woche, wenn sie im Diagramm fehlt. Fehlen die wöchentlichen Klicks der Seite noch, werden sie einmal kostenlos aus der Search Console geladen.

**Mit Website-Wissen abgleichen** steht unter **Belege**. Du siehst das Profil und die geprüften Einträge, die diese Seite als Quelle nennen und heute gelten.

## Eine fehlende Seite planen

**Planung** zeigt gespeicherte Keywords ohne Seite und Themen, die du selbst hinzufügst. Du kannst alle fehlenden Keywords nach Suchvolumen oder Schwierigkeit sortieren. Nach den ersten 500 lädst du über **Mehr** weitere nach. Zu jedem Thema gehört ein Briefing mit vier Teilen.

- **Ziel** nennt Suchen im Monat, Schwierigkeit, Suchabsicht und die Monate mit den meisten Suchen. Hier siehst du auch deine Notizen.
- **Aufbau** behält deine eigenen Überschriften. Sonst kommen Vorschläge aus den neuesten gespeicherten Suchergebnissen. Dazu zählen auch die hier gekauften Ergebnisse. Hast du die erste Seite schon verglichen, siehst du, wie viele Seiten jeden Punkt behandeln. Das gilt auch bei einer leeren Trefferliste.
- **Fakten** zeigt, was dein Wissen zum Thema hergibt und was fehlt. Trage die Antwort gleich dort ein. Sie steht danach auch unter **Wissen**. Darfst du Einträge nicht bestätigen, übernimmt das jemand aus dem Team.
- **Links** nennt eigene Seiten, auf die die neue Seite verlinken sollte.

Kopie und Agentenauftrag übernehmen deine Notizen und deine Gliederung. Öffnest du ein unverändertes Briefing erneut, bleibt die Aufgabe dieselbe. Löschst du ein Thema in der Planung, landen alle Fassungen des Briefings für 30 Tage im Papierkorb. Mit **Rückgängig** holst du sie gemeinsam zurück.

## Einen Text prüfen

**Text prüfen** läuft im Browser und verwirft den Text beim Schließen. Ab 120 Wörtern entspricht der Wert dem prozentualen Anteil erfüllter, anwendbarer Kriterien. Nicht messbare Kriterien senken ihn nicht. Eine Zahl ohne Markdown-Link im selben Absatz ist ein Hinweis zur Quellenprüfung. Sie beeinflusst den Wert nicht.

## Woher die Zahlen kommen

Klicks, Impressionen und Positionen umfassen die letzten drei Monate der Search Console und die drei Monate davor. Die Suchanfragen einer Seite folgen dem Zeitraum, den du oben wählst. Für Google gilt die pazifische Zeit. Google blendet manche Suchanfragen aus, ihre Summe kann deshalb unter dem Gesamtwert der Seite liegen. Gespeicherte Positionen haben ihr eigenes Datum in UTC. Beide Quellen können an unterschiedlichen Tagen enden.
