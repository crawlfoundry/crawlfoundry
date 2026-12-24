# Eine Website prüfen

Ein Site Audit prüft die Seiten deiner Website, bewahrt zu jedem Befund den Nachweis auf und vergleicht mehrere Läufe. Den ersten Crawl erklären die [Ersten Schritte](getting-started.md). Diese Seite beschreibt Einstellungen und Auswertungen.

## Einstellungen eines Crawls

Öffne **Site Audit → Neuer Crawl**.

- **Modus**: **Website crawlen** folgt den Links ab der Startseite und kann die Sitemap nutzen. **Nur Sitemap** prüft die Adressen aus der Sitemap. **URL-Liste** prüft genau die Adressen, die du einträgst.
- **Seitenlimit**: bis zu 5.000 Seiten. Der Betreiber kann für eine eigene Website [bis zu 10.000 Seiten](public-https.md#5001-bis-10000-seiten-im-eigenbetrieb-prüfen) freigeben.
- **JavaScript rendern** erscheint, wenn der Betreiber das [JavaScript-Rendering](renderer.md) eingeschaltet hat. **Automatisch je Vorlage** rendert Stichproben und weitet sie aus, wo sich der Inhalt unterscheidet. **Alle Seiten** rendert jede Seite. **Aus** liest das ursprüngliche HTML.

Der Crawler gibt sich zu erkennen, beachtet die robots.txt und wird langsamer, wenn der Server das verlangt. Er liest nur. Er schickt keine Formulare ab und meldet sich nirgends an.

Jeder Crawl ruft die Seiten als mobiler Browser ab, so wie Google. Wo sich die Desktop-Version unterscheiden kann, holt er auch diese. Im Kopf des Berichts wechselst du zwischen **Mobil** und **Desktop**.

## Crawls wiederholen und Meldungen erhalten

Mit **Automatisieren** wiederholst du einen Crawl täglich, wöchentlich oder monatlich. Unter **Benachrichtigungen** legst du fest, wer von abgeschlossenen Läufen, Fehlern und Schwellenwerten erfährt, in der App oder per E-Mail. Ein Schwellenwert kann neue Fehler und Warnungen oder eine gefallene Bewertung melden. Verglichen wird mit dem letzten Lauf mit denselben Einstellungen, jede Änderung meldet einmal. Der erste Lauf hat noch keinen Vergleich.

## Wenn ein Crawl vorzeitig endet

Verliert ein Crawl seinen Worker oder erreicht er sein Zeitlimit, kann er als **Abgebrochen · Teilbericht** enden. Der Bericht enthält die bis dahin gesicherten Seiten. Er gilt als abweichender Umfang und wird nicht mit einem vollständigen Lauf verglichen.

Mit **Prüfung abbrechen** beendest du einen laufenden Crawl selbst. Das kann nur die Person, die ihn gestartet hat. Frühere Ergebnisse bleiben und es entsteht kein Teilbericht. Ein wartender Crawl endet sofort. **Abgleich läuft** heißt, dass der Crawldienst den Auftrag vielleicht schon angenommen hat. Er endet dann, sobald der Dienst geantwortet hat, spätestens nach 24 Stunden. Den Browser zu schließen, beendet keinen Crawl.

## Zwei Crawls vergleichen

Öffne **Crawls** und wähle zwei Läufe. Beide behalten die Regeln, mit denen sie geprüft wurden. Ein Befund gilt nur als behoben, wenn beide Läufe dieselbe Seite unter denselben Bedingungen gemessen haben. Eine andere Quelle, ein anderes Seitenlimit oder andere Pfade sowie Regeln, die neuer sind als der ältere Lauf, erscheinen als nicht vergleichbar.

**Strukturierte Daten beider Läufe** vergleicht den Anteil der gemessenen Seiten mit JSON-LD. Wähle einen Wert, um seine URLs zu sehen.

**HTTP-Status der geprüften URLs** in der Übersicht zählt jede Seite einmal mit ihrer letzten Antwort. Wähle 4xx oder 5xx, um die passenden Seiten zu öffnen.

## Schwach verlinkte Seiten finden

Öffne **Links** und dann **Klicktiefe**. Unter **Interne Linkstärke** filterst du nach **Nur eine Quellseite** oder **Ohne Link aus dem Inhalt**. Eine Seite, die nur über das Menü erreichbar ist, verdient oft einen Link aus einem verwandten Artikel.

- Jede Quellseite zählt einmal, auch wenn sie mehrfach auf dasselbe Ziel verweist. Links einer Seite auf sich selbst zählen nicht.
- Adressen aus der Sitemap ohne eingehende Links erscheinen nach einem vollständigen Crawl mit Sitemap und ohne Pfadgrenzen.
- **Links → Quellseiten vorschlagen** in den Details einer URL sucht Seiten mit ähnlichen Begriffen, die noch nicht dorthin verweisen. Prüfe den Zusammenhang, bevor du einen Link setzt. Der Vorschlag ändert nichts an deiner Website.
- **Häufigste interne Linktexte** zeigt die zehn häufigsten Texte des aktuellen Filters mit Quellen und Zielen.

Die interne Autorität von 0 bis 100 ist ein Perzentil innerhalb der Links dieses Crawls. Werte nahe 0 gehören zu den am schwächsten verlinkten Seiten. Links aus dem Inhalt zählen mehr als Links aus Menü und Fußzeile. Der Wert ist keine Kennzahl einer Suchmaschine und berücksichtigt keine Links anderer Websites.

## Ladezeiten nach URL-Gruppe vergleichen

Öffne **Leistung**. Ist deine Besucherstatistik verbunden, gruppiert **Performance nach URL-Gruppe** die Seiten des gespeicherten Berichts. **Verzeichnis** nutzt das erste Verzeichnis der Adresse. **URL-Muster** fasst Adressen mit gleichem Aufbau zusammen, zum Beispiel alle Beiträge eines Blogs.

Jede Gruppe zeigt, wie viele URLs einen gemessenen P75-Wert haben, wie viele davon gut, ausbaufähig oder kritisch sind, und den niedrigsten und höchsten Wert. Einen Durchschnitt der Gruppe gibt es nicht. Es zählen nur Seiten unter den ersten 100 Einträgen des Besucherberichts. **Gespeicherte Werte neu anzeigen** liest vorhandene Werte. **Seitenwerte abrufen** fragt eine einzelne URL ab.
