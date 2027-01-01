# Sehen, welche Seiten sich lohnen

Wähle die Website und öffne **Content**. Der Bereich liest die neueste Prüfung, die Search Console und deine gespeicherten Keywords. Für die Übersicht brauchst du weder KI noch eine bezahlte Abfrage. Deine Website wird dabei nicht besucht.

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

Unter **Chancen** findest du auch defekte Links, für deren Ziel Google keine Daten hat. **Alle Seiten** zeigt Seiten, die die Prüfung lesen konnte oder die Google kennt. Mit den Gründen über der Liste kannst du filtern. Eine Seite steht nur unter ihrem stärksten Grund.

| Grund            | Wann er gilt                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| Seite fehlt      | Die Prüfung meldet 404 oder 410 und empfiehlt dir, Links zu prüfen oder eine Weiterleitung einzurichten       |
| Verliert Klicks  | Mindestens 20 % und fünf Klicks weniger als in den drei Monaten davor oder eine deutlich schlechtere Position |
| Kurz vor Seite 1 | Mittlere Position über 10 und bis 20                                                                          |
| Veraltet         | Der Text ist seit mindestens einem Jahr gleich                                                                |
| Überschneidung   | Google zeigt mehrere deiner Seiten für dieselbe Suche                                                         |
| Zu dünn          | Wenig Text                                                                                                    |
| Thema ohne Seite | Ein gespeichertes Keyword, zu dem keine deiner Seiten passt                                                   |

Sortiere nach jeder Spalte oder wechsle zur **Karte**. Sie zeigt Bewertung und mögliche Klicks auf einen Blick. Ein Klick auf eine Zeile öffnet die Einzelheiten neben der Liste. Am Handy ersetzen sie die Liste. Mit **Zurück zur Liste** findest du deine Stelle wieder. Ein Strich heißt, dass ein Wert unbekannt ist. Fahre darüber und du liest, warum.

Unter **Seite fehlt** kannst du auch ohne Bewertung eine Aufgabe anlegen. Wähle **In Planung**, um Links zur fehlenden Seite zu entfernen oder eine Weiterleitung zu prüfen. Die Aufgabe ändert deine Website nicht. **Thema ohne Seite** zeigt dagegen Keywords für neue Inhalte.

Wähle Seiten aus und übernimm sie in die Planung. Für jede Seite mit offenen Schritten entsteht eine kostenlose Aufgabe im Action Center. Bestehende Aufgaben zählen getrennt. Seiten mit Fehlern und inzwischen neu gewählte Seiten bleiben ausgewählt. **So lassen** nimmt eine Seite aus der Liste, bis du sie zurückholst. Du findest sie unter **Alle Seiten**.

**Tabelle herunterladen** übernimmt die Filter der Liste oder Karte. Wenn die Anzahl der Seiten nicht geladen wird, wähle **Erneut versuchen**.

Vor der ersten Prüfung siehst du die Seiten, die Google kennt. Die Prüfung ergänzt Bewertung und nächste Schritte.

## Eine Seite verbessern

Steht für eine Seite nur eine Pflegeaufgabe an, siehst du sie als nächsten Schritt. Mit **In Planung** übernimmst du sie direkt von der Seite aus.

Hat die letzte Prüfung 404 oder 410 ergeben, prüfe die vorgeschlagene Weiterleitung oder entferne veraltete Links. Eine Aufgabe hält den Vorschlag fest. Links und Weiterleitungen bleiben unverändert.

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

**Text prüfen** öffnet **Text mit Wissen vergleichen**. Es gibt ein Feld für beides. Füge deinen Text ein oder die Adresse einer Seite deiner Website, die Zeile darunter sagt, was erkannt wurde. Unter dem Feld stehen eigene Seiten zum Anklicken, die zuletzt geänderten zuerst. Bei jeder Seite in der Liste und in ihrem Menü findest du **Mit Wissen vergleichen**. Das Lesen einer Seite dauert bis zu 45 Sekunden. Läuft die Zeit ab, öffne die Seite und versuche es noch einmal.

Wenn du einen gespeicherten Vergleichslink öffnest, lädt zuerst die Adresse der Seite. Scheitert das Laden, wähle **Erneut versuchen**.

Links steht danach dein Text mit markierten Stellen, rechts, was dein Wissen dazu sagt. Jede Abweichung zeigt beides, dazu Quelle und Datum. Ein Klick rechts springt links zur Stelle und umgekehrt.

- **Ersetzen** gibt es nur für Wörter aus deiner Liste und die Schreibweise deines Namens. Bei drei Treffern wählst du **Alle 3 ersetzen**. Mit **Rückgängig** nimmst du einen Schritt zurück.
- Zahlen entscheidest du selbst, mit **Text ändern** oder **Wissen ändern**.
- **Passt so** nimmt eine Abweichung aus der Liste.
- Eine Seite deiner Website kannst du hier nur ansehen. Ändere sie dort, wo du sie pflegst.

Die Wortliste prüft die genaue Wortform. „Billig“ trifft etwa nicht auf „billige“ zu. Ist die genaue Stelle unklar, helfen dir Absatz und Zitat. Verglichen werden höchstens 50 Zahlen und Namen und 50 Wörter.

**Aufbau** prüft den Text ohne dein Wissen. Ab 120 Wörtern entspricht der Wert dem prozentualen Anteil erfüllter, anwendbarer Kriterien. Nicht messbare Kriterien senken ihn nicht. Eine Zahl ohne Markdown-Link im selben Absatz ist ein Hinweis zur Quellenprüfung. Sie beeinflusst den Wert nicht. Suchbegriff und Seitentitel kannst du dort ergänzen.

Beim Vergleich zählen 1.200,50 Euro und 1,200.50 Euro als gleicher Preis. Antwortet die Seite nicht rechtzeitig, kannst du es erneut versuchen. Fehlt lesbarer Text, füge ihn selbst ein.

Der Vergleich ist kostenlos und speichert weder den Entwurf noch die Seite. Deinen Text schickst du mit **Vergleichen** an den Server, dafür reicht Leserecht für Content. Um eine Seite zu lesen, brauchst du Schreibrecht für Content und eine öffentliche Adresse ohne Suchparameter. Eine Weiterleitung zu einer fremden Website wird blockiert. Was dein Wissen dazu sagt, siehst du mit Leserecht für Wissen.

Mit **Text kopieren** übernimmst du den geprüften Entwurf. Blockiert dein Browser das Kopieren, wähle **Bearbeiten** und kopiere den Text von Hand.

## Wissen hinzufügen

Unter **Wissen → Hinzufügen** kannst du eine Seite, eine Datei oder Text übernehmen oder deine Website analysieren lassen. [Quellen, Kosten und Grenzen](knowledge.md#eine-quelle-hinzufügen).

## Wörter festlegen

Lege im Firmenprofil fest, [welche Wörter du vermeiden und was du stattdessen schreiben möchtest](knowledge.md#wörter-festlegen).

## Eine Frage vergleichen

Öffne **Content → Content-Vergleich** und schreib die Suche deiner Kunden auf. Du kommst auch aus einer Seite, aus einer beobachteten KI-Frage, aus der Keyword-Recherche und aus der Tiefenanalyse dorthin. Die Frage steht dann schon im Feld. Gekauft wird erst mit deinem Klick auf den Knopf mit dem Preis.

1. **Was Suchende wissen wollen** zeigt Fragen, die zu deiner Suche passen und die andere Seiten oder KI-Antworten stellen oder beantworten. Überschriften deiner eigenen Seite reichen dafür nicht. Gezählt werden nur Quellen, die sich lesen ließen. Wenige Fragen sind kein Fehler.
2. **Wer es beantwortet** zeigt die KI-Antworten im Wortlaut und die Websites dahinter. Google ist mit der KI-Übersicht der Ergebnisseite dabei. Zeigt Google keine, steht das dort. **Nicht unter den ersten 10** steht nur da, wenn alle diese Plätze bekannt sind. Sonst liest du **Bei Google nicht gefunden** oder **Platz unbekannt**.
3. **Was bei dir fehlt** stellt deine Seite neben eine andere. Ein Klick auf ein Zitat öffnet die Quelle. **Nicht gefunden** heißt, dass die ganze Seite gelesen wurde und keine Antwort darin stand. **Nicht lesbar** lässt das offen.
4. **Was du schreibst** liefert einen Absatz je offener Frage. Was nur du weißt, trägst du direkt im Text ein. Danach legst du eine Aufgabe an oder öffnest alles als Entwurf. Auf deiner Website ändert sich dabei nichts.

Passt keine deiner Seiten, siehst du die nächsten und warum sie nicht passen. Du kannst eine andere Seite wählen. Google und die KIs werden dafür nicht noch einmal gefragt. Du kannst einen laufenden Vergleich stoppen und die Seite jederzeit verlassen. Fehlt noch ein Beleg, wartet Crawl Foundry darauf und kauft nichts doppelt.

Kommen die Google-Ergebnisse, eine KI-Antwort oder der Textvergleich nicht an, siehst du den Grund und den nächsten Schritt. Jeden Teil kannst du einzeln erneut abrufen. Der Höchstpreis steht am Knopf. Fehlt Google und hat höchstens eine KI geantwortet, steht oben, was fehlt, und darunter, was belegt ist. Als fertiger Vergleich gilt das nicht.

## Was ein Content-Vergleich kostet

Du bestätigst die Ergebnisseite, die gewählten Antworten und die Auswertung zusammen. Vorher siehst du, was du kostenlos wiederverwenden kannst, die Einzelpreise, Gebühren, die Gültigkeit und den Höchstpreis je Zahler. Rechnungen deiner Anbieter stehen getrennt vom Guthaben. Wie viel Guthaben übrig ist, siehst du mit Zugriff auf die Abrechnung.

Passende Messungen kannst du 24 Stunden lang wiederverwenden. Die KI-Übersicht von Google stammt von derselben Ergebnisseite. Eine leere Antwort lässt offen, ob Google eine Übersicht gezeigt hat. Die Ergebnisseite kann trotzdem Geld kosten.

Für die Auswertung gilt deine gespeicherte Wahl, sonst das zuletzt verbundene Konto. Ist dein Abo nicht bereit, siehst du in der Vorschau einen Wortvergleich. Dein Guthaben springt dafür nicht ein. Wenn du abbrichst, zahlst du nur für gelieferte Teile. Offene Belege werden anhand der Auftragsnummer geprüft.

Bei langen Seiten verteilt die Auswertung den verfügbaren Platz auf alle Quellen. Für eine gültige Antwort zahlst du auch dann aus deinem Guthaben, wenn sie keine Treffer enthält. Unlesbare oder ungültige Antworten kosten dich kein Guthaben. Sobald die Abrechnung abgeschlossen ist, kannst du die eigene Seite wechseln.

Du kannst Aufgaben nach **Content-Vergleich** filtern. Du siehst die Frage und, falls vorhanden, die Zielseite. Auch in der Aktivität, den Auftragsdetails und der Abrechnung findest du den Auftrag unter **Content-Vergleich**.

## Woher die Zahlen kommen

Klicks, Impressionen und Positionen umfassen die letzten drei Monate der Search Console und die drei Monate davor. Für die Suchanfragen einer Seite gilt der gewählte Zeitraum. Für Google gilt die pazifische Zeit. Google blendet manche Suchanfragen aus, ihre Summe kann deshalb unter dem Gesamtwert der Seite liegen. Gespeicherte Positionen haben ihr eigenes Datum in UTC. Beide Quellen können an unterschiedlichen Tagen enden.
