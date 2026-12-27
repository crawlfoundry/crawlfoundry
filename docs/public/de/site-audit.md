# Eine Website prüfen

Ein Site Audit prüft die Seiten deiner Website, bewahrt zu jedem Befund den Nachweis auf und vergleicht mehrere Läufe. Den ersten Crawl erklären die [Ersten Schritte](getting-started.md). Diese Seite beschreibt Einstellungen und Auswertungen.

## Einstellungen eines Crawls

Öffne **Site Audit → Neuer Crawl**.

- **Modus**: **Website crawlen** folgt den Links ab der Startseite und kann die Sitemap nutzen. **Nur Sitemap** prüft die Adressen aus der Sitemap. **URL-Liste** prüft genau die Adressen, die du einträgst.
- **Seitenlimit**: bis zu 5.000 Seiten. Der Betreiber kann für eine eigene Website [bis zu 10.000 Seiten](public-https.md#5001-bis-10000-seiten-im-eigenbetrieb-prüfen) freigeben.
- **JavaScript rendern** erscheint, wenn die [JavaScript-Darstellung](renderer.md) verfügbar ist. HTML kannst du auch ohne sie prüfen. **Automatisch je Vorlage** rendert Stichproben und weitet sie aus, wo sich der Inhalt unterscheidet. **Alle Seiten** rendert jede Seite. **Aus** liest das ursprüngliche HTML.

Der Crawler gibt sich zu erkennen, beachtet die robots.txt und wird langsamer, wenn der Server das verlangt. Er liest nur. Er schickt keine Formulare ab und meldet sich nirgends an.

Der Crawler ruft zuerst die mobile Seite ab. Die Desktop-Version prüft er stichprobenartig und wenn sich die Seite je nach Gerät unterscheiden kann. Die Website erkennt bei jeder Anfrage das Gerät und Crawl Foundry, auch ohne Kontaktadresse. Im Kopf des Berichts wechselst du zwischen **Mobil** und **Desktop**.

## Crawls wiederholen und Meldungen erhalten

Mit **Automatisieren** wiederholst du einen Crawl täglich, wöchentlich oder monatlich. Unter **Benachrichtigungen** legst du fest, wer von abgeschlossenen Läufen, Fehlern und Schwellenwerten erfährt, in der App oder per E-Mail. Ein Schwellenwert kann neue Fehler und Warnungen oder eine gefallene Bewertung melden. Verglichen wird mit dem letzten Lauf mit denselben Einstellungen, jede Änderung meldet einmal. Der erste Lauf hat noch keinen Vergleich.

## Wenn ein Crawl vorzeitig endet

Verliert ein Crawl seinen Worker oder erreicht er sein Zeitlimit, kann er als **Abgebrochen · Teilbericht** enden. Der Bericht enthält die bis dahin gesicherten Seiten. Er gilt als abweichender Umfang und wird nicht mit einem vollständigen Lauf verglichen.

Mit **Prüfung abbrechen** beendest du einen laufenden Crawl selbst. Das kann nur die Person, die ihn gestartet hat. Frühere Ergebnisse bleiben und es entsteht kein Teilbericht. Ein wartender Crawl endet sofort. **Abgleich läuft** heißt, dass der Crawldienst den Auftrag vielleicht schon angenommen hat. Er endet dann, sobald der Dienst geantwortet hat, spätestens nach 24 Stunden. Den Browser zu schließen, beendet keinen Crawl.

## Zwei Crawls vergleichen

Öffne **Crawls** und wähle zwei Läufe. Beide behalten die Regeln, mit denen sie geprüft wurden. Ein Befund gilt nur als behoben, wenn beide Läufe dieselbe Seite unter denselben Bedingungen gemessen haben. Eine andere Quelle, ein anderes Seitenlimit oder andere Pfade sowie Regeln, die neuer sind als der ältere Lauf, erscheinen als nicht vergleichbar.

Ein gespeicherter Vergleich öffnet dieselben Laufnummern, auch wenn sie aus der Liste fallen. Für die Summen zählen nur gemeinsame Prüfungen. Neue Prüfungen sind gesondert markiert. Ändern sich die Regeln, siehst du im Verlauf des Health Scores einen Hinweis. Der Unterschied zum Vorlauf entfällt. Der Verlauf zeigt auch in der Desktop-Ansicht die mobilen Werte.

**Strukturierte Daten beider Läufe** vergleicht den Anteil der gemessenen Seiten mit JSON-LD. Wähle einen Wert, um seine URLs zu sehen.

**HTTP-Status der geprüften URLs** in der Übersicht zählt jede Seite einmal mit ihrer letzten Antwort. Wähle 4xx oder 5xx, um die passenden Seiten zu öffnen.

## Einen Befund akzeptieren

Manche Befunde sind gewollt, zum Beispiel fehlende Beschreibungen in einem Archiv. Öffne den Befund und wähle **Ausnahmen**. Eine Ausnahme gilt für die ganze Website, einen Ordner oder eine einzelne Seite. Sie braucht einen Grund, zeigt, wer sie angelegt hat, und kann an einem Tag deiner Wahl enden. Alle mit Zugang zur Website sehen sie.

Eine Ausnahme für die ganze Website nimmt den Befund aus der Liste. **Ausnahmen einblenden** zeigt ihn wieder. Der Score zählt den Befund weiter, eine Ausnahme lässt eine Website also nie besser aussehen, als sie ist.

Befunde, die du früher in deinem Browser ausgeblendet hast, werden zu Ausnahmen für die ganze Website, sobald jemand mit Bearbeitungsrecht das Audit in diesem Browser wieder öffnet.

## Schwach verlinkte Seiten finden

Öffne **Links** und dann **Klicktiefe**. Unter **Interne Linkstärke** filterst du nach **Nur eine Quellseite** oder **Ohne Link aus dem Inhalt**. Eine Seite, die nur über das Menü erreichbar ist, verdient oft einen Link aus einem verwandten Artikel.

- Jede Quellseite zählt einmal, auch wenn sie mehrfach auf dasselbe Ziel verweist. Links einer Seite auf sich selbst zählen nicht.
- Adressen aus der Sitemap ohne eingehende Links erscheinen nach einem vollständigen Crawl mit Sitemap und ohne Pfadgrenzen.
- **Links → Quellseiten vorschlagen** in den Details einer URL sucht Seiten mit ähnlichen Begriffen, die noch nicht dorthin verweisen. Prüfe den Zusammenhang, bevor du einen Link setzt. Der Vorschlag ändert nichts an deiner Website.
- **Häufigste interne Linktexte** zeigt die zehn häufigsten Texte des aktuellen Filters mit Quellen und Zielen.

Die interne Autorität von 0 bis 100 ist ein Perzentil innerhalb der Links dieses Crawls. Werte nahe 0 gehören zu den am schwächsten verlinkten Seiten. Links aus dem Inhalt zählen mehr als Links aus Menü und Fußzeile. Der Wert ist keine Kennzahl einer Suchmaschine und berücksichtigt keine Links anderer Websites.

## Ladezeiten nach URL-Gruppe vergleichen

Unter **Leistung** siehst du den Fortschritt der Labormessung. Öffne eine Seite im Labor, um unter **Technik** die Messwerte für das gewählte Gerät zu sehen. Bei einer Messung aus den letzten 24 Stunden werden vorhandene Desktop-Werte mit übernommen. Fehlen sie, kannst du zu den mobilen Werten wechseln. Eine blockierende Datei zählt je Seite einmal mit ihrer längsten Verzögerung. Ein KB entspricht 1.000 Byte.

Öffne **Leistung**. Ist deine Besucherstatistik verbunden, gruppiert **Performance nach URL-Gruppe** die Seiten des gespeicherten Berichts. **Verzeichnis** nutzt das erste Verzeichnis der Adresse. **URL-Muster** fasst Adressen mit gleichem Aufbau zusammen, zum Beispiel alle Beiträge eines Blogs.

Jede Gruppe zeigt, wie viele URLs einen gemessenen P75-Wert haben, wie viele davon gut, ausbaufähig oder kritisch sind, und den niedrigsten und höchsten Wert. Einen Durchschnitt der Gruppe gibt es nicht. Es zählen nur Seiten unter den ersten 100 Einträgen des Besucherberichts. **Gespeicherte Werte neu anzeigen** liest vorhandene Werte. **Seitenwerte abrufen** fragt eine einzelne URL ab.

## Echte Ladezeiten bei Chrome-Nutzern

**Leistung** zeigt, wie lange Chrome-Nutzer bei deiner Website wirklich warten. Die Werte stammen aus dem öffentlichen [Chrome UX Report](https://developer.chrome.com/docs/crux) von Google und kosten nichts. Der Betreiber muss dafür [einen Schlüssel hinterlegen](providers.md#kostenlose-zugänge).

- **Werte abrufen** holt bis zu 40 Wochen. Jede Woche fasst 28 Tage zusammen und zählt den Wert, den drei von vier Besuchen einhalten. Neue Zahlen gibt es einmal je Woche.
- Nach dem ersten Abruf kommen neue Wochen jeden Dienstag von selbst, für deine Website und deine bestätigten Wettbewerber. Einzelne Seiten, archivierte Websites und Wettbewerber ohne das Modul Wettbewerb bleiben außen vor. Antwortet die Quelle nicht, versucht es Crawl Foundry innerhalb einer guten Stunde dreimal und am nächsten Tag wieder.
- **Zu wenige Besuche** heißt, dass Google für diese Adresse oder dieses Gerät nichts veröffentlicht. Das ist nie eine Null und kein Urteil über deine Website.
- Wähle über den Werten **Echte Besucher**. Die drei Hauptzahlen zeigen, wie sich die Besuche verteilen, deinen Platz unter den bestätigten Wettbewerbern und daneben den Laborwert des letzten Crawls. Darunter stehen der Verlauf aller Websites und der Vergleich. Die gestrichelten Linien sind die Grenzwerte von Google.
- Die Tabelle zeigt jede bekannte Seite mit ihrer Lage auf der Skala von gut bis schlecht. Suche nach einem Teil der Adresse, filtere langsame Seiten oder sortiere nach einem Wert oder nach Klicks. **Weitere Seiten abrufen** holt die 25 Seiten mit den meisten Klicks, die noch keine Werte haben. Für ausgewählte Seiten holst du neue Werte oder legst Aufgaben an, bis zu 25 auf einmal.
- Eine Seite öffnet sich mit ihrem eigenen Verlauf neben der ganzen Website und mit ihrem Laborwert.
- Labor, Chrome-Nutzer und deine eigene Besuchermessung messen anders und werden nie verrechnet. Für die Reaktion auf Eingaben gibt es keinen Laborwert, weil dort niemand klickt. iPhones fehlen, weil Google Chrome auf iOS nicht zählt.
- Google sieht beim Abruf die Adresse, keine Person und kein Konto.

Ein [verbundenes Programm](mcp.md) liest mit `chrome_speed` auch einzelne Seiten und bestätigte Wettbewerber. `audit_start` mit `action: chrome_speed` holt neue Werte und braucht das Recht `run` im Bereich Audit. Die REST-Pfade unter `/api/v1/sites/{siteId}` sind `GET /chrome-speed`, `GET /chrome-speed/compare` und `POST /chrome-speed/update`. Die Ansicht `pages` mit `GET /chrome-speed/pages` listet die Seiten mit Suche, Filter und Sortierung.

## Seiten mit Wettbewerbern vergleichen

Ladezeiten echter Besucher sagen, wie lange Menschen warten, aber nicht warum. Schalte unter **Leistung** und **Echte Besucher** die Karte **Vergleich** auf **Seiten** um und wähle **Seiten vergleichen**. Der eigene Crawler liest die Startseite und bis zu neun weitere Seiten deiner Website und jedes bestätigten Wettbewerbers. Das kostet nichts und läuft nur, wenn jemand den Knopf drückt.

- Zuerst kommen Seiten, die du aus Domaindaten, Suchergebnissen, Backlinks und Klicks von Google schon kennst. Sind es weniger als zehn, füllen die ersten Links der Startseite auf. Adressen mit Fragezeichen bleiben außen vor.
- Je Seite zählt er Antwortzeit, Größe des HTML, die im HTML genannten Skripte, Stile und Bilder, Titel, Beschreibung, H1, strukturierte Daten, Bilder ohne Text und `noindex`. Dateien, die erst Skripte nachladen, fehlen. Ihre Zahl ist deshalb nicht das Gewicht der Seite und wird nicht bewertet.
- Die Befunde folgen den Regeln des Audits. Fehler gelten als schlecht, Warnungen als mittel. Texte der Seiten werden nicht gespeichert.
- Wähle eine Website, um alle Werte nebeneinander mit ihren Seiten und Befunden zu sehen.
- Der Crawler beachtet robots.txt und liest höchstens alle fünf Sekunden eine Seite einer Website. Es läuft ein Vergleich zur selben Zeit. Dieser Vergleich und der mit den ersten zehn Treffern lesen für eine Website zusammen bis zu 1.000 Seiten am Tag, und ein Wettbewerber ist an höchstens 100 Vergleichen am Tag beteiligt.
- Nötig ist das Recht, ein Audit zu starten. Ließ sich eine Seite nicht lesen, steht der Grund daneben.

Das ist kein Audit: Jede Seite wird einmal und ohne Browser gelesen, dein Health Score bleibt, wie er ist. Programme starten ihn mit `audit_start` und `action: competitor_pages` und lesen ihn mit `chrome_speed` und `view: competitor_pages`. Der REST-Pfad ist `/site-comparison`, mit `POST` und `GET`.
