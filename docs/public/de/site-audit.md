# Eine Website prüfen

Suche unter Seiten nach einem Teil des URL-Pfads. Seitentitel werden dabei nicht durchsucht. Du kannst Emoji einfügen. Besteht die Eingabe nur aus unsichtbaren Zeichen, gib ein sichtbares Zeichen ein oder leere das Feld.

Ein Site Audit prüft die Seiten deiner Website, bewahrt zu jedem Befund den Nachweis auf und vergleicht mehrere Läufe. Den ersten Crawl erklären die [Ersten Schritte](getting-started.md). Diese Seite beschreibt Einstellungen und Auswertungen.

## Einstellungen eines Crawls

Öffne **Site Audit → Neuer Crawl**.

- Wähle **Ganze Website**, um internen Links zu folgen. Du kannst Subdomains einbeziehen. Mit **Nur ein Teil** prüfst du etwa `/blog`. Für eine gespeicherte Kopie wählst du **HTML-Dateien hochladen**.
- Öffne **Crawler** in den Einstellungen der Website. Unter **Seiten je Crawl** wählst du bis zu 5.000 Seiten. Der Betreiber kann für eine eigene Website [bis zu 10.000 Seiten](public-https.md#5001-bis-10000-seiten-im-eigenbetrieb-prüfen) freigeben.
- Ist die [JavaScript-Darstellung](renderer.md) verfügbar, wähle bei **JavaScript** den Knopf **Ändern**. **Automatisch** beginnt mit Stichproben. **Auf allen Seiten** führt Skripte auf jeder Seite aus, solange die Zeit reicht. **Aus** prüft das ursprüngliche HTML.

Bei einer einzelnen freigegebenen HTTPS-Prüfung ohne JavaScript erscheint ab zwei Seiten **Seiten finden über**. Wähle **Interne Links**, **Nur die Sitemap** oder **Eigene URL-Liste**. Für eine Liste trägst du **URLs oder Pfade** ein.

Beide Sucharten prüfen zuerst die Startseite, auch wenn sie in der Sitemap fehlt. Bei **Interne Links** haben verlinkte Seiten Vorrang. Bei **Nur die Sitemap** folgen die gelisteten Seiten auch dann, wenn die Startseite mit 401 oder 404 antwortet. Je nach Seitenlimit lesen wir bis zu 500 untergeordnete Sitemaps.

Bei ungeprüften Sitemap-Zielen oder unklaren Hauptadressen bleibt die jeweilige Prüfung offen. Ein Duplikat zählt erst als neu oder behoben, wenn der Vergleich alle betroffenen Seiten umfasst.

Nach einem Neustart nutzt die Prüfung gespeicherte Antworten und behält die verbleibende Wartezeit je Suchart bei. Ein Strich bedeutet, dass beim Speichern die Angaben zur Wartezeit fehlten.

Der Crawler gibt sich zu erkennen, beachtet die robots.txt und wird langsamer, wenn der Server das verlangt. Er liest nur. Er schickt keine Formulare ab und meldet sich nirgends an.

Auch bei externen Links gelten die Regeln und Pausen jedes Ziels. Antwortet der Server auf die robots.txt mit 403, 404 oder einem ähnlichen Fehler, gibt es keine Regeln und wir prüfen. Bei unlesbaren oder gekürzten Regeln, unklarer Adresse oder offenem Ende einer Weiterleitung bleibt das Ziel ungeprüft. Schleifen und fehlende Ziele siehst du getrennt. Nur erfolgreiche Messungen gelten bis zu 24 Stunden im selben Arbeitsbereich mit derselben Freigabe. Bei einer eigenen Liste, einer Eingrenzung oder einer einzelnen Seite prüfen wir neu. In den Seitendetails siehst du die älteste Messung und die Zeiten einzelner Beispiele.

Die Seitendetails zeigen Vorgaben der Seite und der Serverantwort für alle Suchmaschinen, Googlebot und Bingbot. Zeigen mehrere Seiten mit Status 200 dieselbe Meldung wie „Produkt nicht gefunden“, erscheint der Befund `soft_404`. Lass den Server dort mit 404 oder 410 antworten. Eine einzelne solche Seite belegt noch keine Vorlage und bleibt ungeprüft. Leere Antworten (204) stehen als eigene Seiten im Bericht. Sie zählen nicht als Fehler, gehören aber nicht in die Sitemap. Auf der Startseite findest du Beispiele für Weiterleitungen zu Fehlerseiten. Eine Weiterleitung von HTTP auf HTTPS muss zur passenden geprüften Seite führen. Eine eigene Mobiladresse braucht einen passenden Verweis auf der Desktopseite.

Warnungen zur Antwortzeit von Seiten und Dateien beruhen auf der Zeit bis zum ersten Byte. Eine Gültigkeit von null schaltet HSTS aus. Beim Schutz vor dem Einbetten prüfen wir die vollständige Vorgabe, bevor wir die Anzeige kürzen.

Wenn du Crawl Foundry selbst betreibst, kann der Dienst für den Abruf von Seiten und Sitemaps bis zu 512 MiB Arbeitsspeicher nutzen.

Der Crawler ruft zuerst die mobile Seite ab. Die Desktop-Version prüft er stichprobenartig und wenn sich die Seite je nach Gerät unterscheiden kann. Die Website erkennt bei jeder Anfrage das Gerät und Crawl Foundry, auch ohne Kontaktadresse. Im Bericht wechselst du zwischen **Mobil** und **Desktop**.

## Texte und Links einordnen

Titel und Beschreibung zählen im Seitenkopf. Bei der Länge zählt eine Folge von Leerzeichen als ein Zeichen. Versteckte Hauptüberschriften bleiben außen vor. Artikelköpfe gehören zum Inhalt. Wir vergleichen Titel, Beschreibungen und Hauptüberschriften je Sprache und berücksichtigen Seitenfolgen, wenn sich beide Nachbarn gegenseitig als vorige und nächste Seite nennen. Fehlt der Hauptbereich, vergleichen wir den sichtbaren Seitentext. Bei unsicherer Worttrennung entfällt die Warnung vor zu wenig Text.

Fehlt einer sichtbaren Überschrift der lesbare Text, zählt auch ihr Name aus `aria-labelledby` oder `aria-label`. Der Verweis muss sich auf der Seite eindeutig auflösen lassen. Das gilt auch für Linktexte und für die Ansicht nach dem Laden. Eine leere Hauptüberschrift ohne Namen gilt weiterhin als fehlend.

Eine leere Seite mit Skripten belegt noch keinen nachgeladenen Text. Vergleiche die Wortzahl vor und nach dem Laden. Für die Größe zählt auch die fertig geladene Ansicht. Die Dateigröße der Seite messen wir nach dem Entpacken und vor der Umwandlung der Zeichen.

Nur Links ab der Startseite bestimmen die Klicktiefe. Ein Link zur selben Seite führt nicht weiter. Bei gekürzten Linklisten bleiben bekannte Fehler sichtbar. Fehlen mögliche Quellen, etwa ab der 51. Variante eines Pfads mit Parametern, siehst du die Mindestzahl bekannter Quellen. Dann bewerten wir die Seite nicht als verwaist oder schwach verlinkt.

## Seitenfassungen und strukturierte Daten vergleichen

Der Gerätevergleich prüft bis zu 8.192 Wörter im Haupttext je Fassung, auch bei gleicher Wortzahl. Schon ein einzelner Kauf- oder Buchungslink im Inhalt kann wichtig sein. Bei gekürzten Listen bleibt offen, ob ein Link fehlt. Bei strukturierten Daten siehst du auch Unterschiede je Typ. Titel und externe Hauptadressen werden verglichen, bevor der Bericht sie kürzt oder ausblendet.

Nach JavaScript siehst du neue und verschwundene Links getrennt. Verluste meldet die Prüfung nur, wenn die Seite vollständig und ohne Fehler geladen hat. Fehler vor einem Zeitabbruch bleiben sichtbar. Prüfe zuerst, ob Dateien gesperrt waren.

Die Prüfung strukturierter Daten liest bis zu 64 Blöcke, 128 KiB je Block, 256 KiB insgesamt und 8.192 Objekte oder Listen. Übersprungene Blöcke bleiben ungeprüft. Ist ein Block unlesbar, werden unabhängige Objekte ohne Kennung weiter geprüft. Die Prüfung führt Angaben zur gleichen Kennung vor der Typprüfung zusammen. Unklare Verweise bleiben offen. Geprüft werden Angebote und Bewertungen, die Reihenfolge im Navigationspfad, Veranstaltungsorte und Geschäftsadressen. Bei Rezepten und Videos prüft der Bericht die Bildadresse. Ob das Bild lädt, ist damit noch offen.

## Bilder, Skripte und Stilvorlagen prüfen

Bei Bildern unterscheiden wir direkte und mögliche Quellen. Eine defekte Variante muss nicht auf jedem Gerät erscheinen. Ersatzbilder für Besucher ohne Skripte zählen bei der Prüfung der Bildtexte und Maße mit. Dateien mit abgeschnittenen Parametern bleiben ungeprüft. Das gilt auch für denselben Pfad ohne Parameter, wenn die Messung sonst nicht eindeutig wäre. Dateien weiterer Hosts bleiben ungeprüft.

Bei einzelnen Prüfungen und neuen Zeitplänen bis 5.000 Seiten prüfen wir automatisch bis zu 500 Dateien der Website. Dafür zahlst du nichts zusätzlich. Du kannst die Dateiprüfung im Zeitplan ein- und ausschalten. Sie bleibt aus, bis du sie einschaltest. Für eine bereits bestätigte feste Serie legst du eine neue Serie mit Dateiprüfung an.

Die Übersicht zählt jede Datei einmal. Du siehst, wie viele Dateien wir geprüft haben und warum andere offen sind. Gründe sind die Grenze, eine Sperre durch robots.txt, eine Pause auf Wunsch der Website, ein beschränkter Zugang oder eine nicht erreichbare Datei. Reicht die Zeit, warten wir die Pause ab. Auf der Seite siehst du die Dateipfade und Antworten.

Antworten mit 4xx oder 5xx zählen als Fehler. Bei 401, 403, 429 und 503 bleibt die Datei ungeprüft. Meldet die Website für die Übertragung mehr als 1 MB (1.000.000 Byte), siehst du eine Warnung. Bei Skripten und Stilvorlagen akzeptieren wir komprimierte Dateien. Fehlende Größen bleiben unbekannt. Eine Weiterleitung zählt als erreichbar. Das Ziel prüfen wir dabei nicht. Der Fehler ist behoben, wenn die Datei wieder erreichbar ist oder die Seite sie nicht mehr einbindet. Unbekannte Ergebnisse belegen keine Änderung. Schließt du eine Datei bei der nächsten Prüfung aus, zählt das nicht als Behebung.

Regelsatz 14 nutzt dieselben Antworten, ohne den Dateiinhalt zu laden. Bei einer direkten Antwort mit Status 200 siehst du unter **Bilder und Ressourcen** die gemeldete Größe, den Dateityp, die Angabe zum Speichern und die Zeit bis zum Antwortbeginn. Fehlende oder unklare Werte bleiben unbekannt.

- `asset_empty` bedeutet, dass die Website 0 Byte meldet. Lade die vollständige Datei hoch oder entferne den Verweis.
- `asset_type` zeigt einen unpassenden Dateityp an, etwa eine Webseite anstelle eines Bildes. Prüfe die Adresse und den gemeldeten Typ.
- `asset_cache` bedeutet, dass sowohl `Cache-Control` als auch `Expires` fehlen. Lege eine Speicherdauer fest oder verbiete das Speichern ausdrücklich. Auch `no-store` zählt als Angabe.
- `asset_slow` zeigt, dass die Antwort erst nach mehr als 800 ms begann. Prüfe die Zeit erneut. Bleibt sie hoch, stelle die Datei fertig bereit.

Über REST und MCP kannst du die Prüfung mit `assets: false` ausschalten. In der Befundliste und in `audit_findings` findest du die vier Regeln sowie `asset_broken` und `asset_large`. In `page_details` unter `resources` siehst du die Größe (`bytes`) und unter `delivery` den erkannten Typ (`type`), ob eine Angabe zum Speichern vorliegt (`cache`) und die Antwortzeit in Millisekunden (`ttfb`), soweit gemessen. Bei aktiver Prüfung siehst du die Zahlen in `run.assets` und die Abrufgrenze. Wir vergleichen Dateibefunde nur, wenn beide Läufe Dateien geprüft haben. Frühere Bewertungen bleiben gleich. Bleibt eine zuvor betroffene Datei ungeprüft, zeigt die Befundliste keine Änderung an. Im Vergleich siehst du weiterhin, auf welchen Seiten der Fehler nachweislich behoben ist.

Prüfst du auch Subdomains, siehst du sie in den Befunden, den Seitendetails und im Export deiner Auswahl. REST und MCP nennen sie im Feld `host`. Messwerte der Hauptdomain zählen nur für die dort geprüfte Seite, auch wenn der Pfad auf einer Subdomain gleich ist.

Bei einer Nachprüfung nach Regel sind nur Seiten der Hauptdomain ohne zusätzliche Angaben nach einem Fragezeichen möglich. Für Adressen wie `/shop?page=2` wählst du **Interne Links**. Gehört eine Seite zu einer Subdomain, endet die Nachprüfung vor der Preisvorschau. Wähle **Ganze Website** und beziehe Subdomains ein, um diese Seiten erneut zu prüfen.

## Links und Befunde exportieren

Hat der Crawl auch Subdomains geprüft, siehst du im Linkexport die vollständigen Adressen von Quelle und Ziel. Das gilt auch für gefilterte Listen. Bei einer einzigen Domain bleiben die kurzen Pfade erhalten.

Im Markdown-Bericht findest du zu jedem Befund einen Lösungsvorschlag und alle betroffenen Adressen als Text ohne anklickbare Links. Du kannst ihn auch [über REST oder MCP abrufen](mcp-audit.md).

## Sehen, was ein Crawl gemacht hat

Öffne den Crawl unter **Alle Aufträge**. Eine Vorlage ist eine Gruppe gleich aufgebauter Seiten. **JavaScript-Rendering** zeigt zuerst die Vorlagen, die JavaScript brauchen, jeweils mit einer Beispielseite. Alle Vorlagen, bei denen das HTML genügt, stehen in einer Zeile.

Das **Crawl-Protokoll** daneben nennt zu jeder Seite Zeit, Status, Antwortzeit und Größe, immer 20 auf einmal. Ein Klick auf **Zeit** dreht die Reihenfolge um. Seiten ohne Antwort findest du dort unter **Nicht erreichbar**.

## Crawls wiederholen und Meldungen erhalten

Mit **Automatisieren** wiederholst du einen Crawl täglich, wöchentlich oder monatlich. Unter **Benachrichtigungen** legst du fest, wer von abgeschlossenen Läufen, Fehlern und Schwellenwerten erfährt, in der App oder per E-Mail. Ein Schwellenwert kann neue Fehler und Warnungen oder eine gefallene Bewertung melden. Verglichen wird mit dem letzten Lauf mit denselben Einstellungen, jede Änderung meldet einmal. Der erste Lauf hat noch keinen Vergleich.

Unter **Seitenauswahl** wählst du Links und Sitemap, nur die Sitemap oder eine eigene Liste. Die ersten beiden Varianten beginnen auf der Startseite. Ab einem Seitenlimit von zwei kannst du jeweils bis zu 20 Ordner ein- oder ausschließen. Schreibe einen Pfad wie `/shop` pro Zeile, ohne Schrägstrich am Ende. Ausschlüsse haben Vorrang.

Eine Liste prüft nur deine Pfade. Die Startseite gehört nur dazu, wenn du `/` einträgst. Gib bis zu 200 verschiedene Pfade dieser Website ohne Suchparameter ein, einen pro Zeile. Halte das Seitenlimit ein und lass die Ordnerfilter leer. Die Auswahl gilt auch für Zusatzläufe und den zuletzt verpassten Termin beim Nachholen. Kann ein älterer Zeitplan so nicht starten, bearbeite vor dem nächsten Versuch die Seitenauswahl.

## Wenn ein Crawl vorzeitig endet

Enthält eine Seite sehr viel Text in Überschriften und Links, kann die Prüfung diese Texte kürzen. Die Prüfung der Seite läuft weiter.

Ist die Startseite zu groß für die Prüfung, vereinfache sie und starte die Prüfung erneut. Weitere zu große Seiten überspringt der Crawl und prüft die übrigen Adressen weiter.

Bei großen Prüfungen mit vielen Links braucht die Auswertung weniger Speicher. Nach einem Neustart liest Crawl Foundry die gesicherten Seiten in kleinen Gruppen, wenn die Prüfung fortgesetzt werden darf. Die ursprüngliche Zeitgrenze bleibt bestehen.

Verliert ein Crawl seinen Worker oder erreicht er sein Zeitlimit, kann er als **Abgebrochen · Teilbericht** enden. Der Bericht enthält die bis dahin gesicherten Seiten. Er gilt als abweichender Umfang und wird nicht mit einem vollständigen Lauf verglichen.

Mit **Prüfung abbrechen** beendest du einen laufenden Crawl selbst. Das kann nur die Person, die ihn gestartet hat. Frühere Ergebnisse bleiben und es entsteht kein Teilbericht. Ein wartender Crawl endet sofort. **Abgleich läuft** heißt, dass der Crawldienst den Auftrag vielleicht schon angenommen hat. Er endet dann, sobald der Dienst geantwortet hat, spätestens nach 24 Stunden. Den Browser zu schließen, beendet keinen Crawl.

## Hauptadressen und Sprachen

Site Audit löst Links mit der ersten Basisadresse im HTML auf. Die Hauptadressen aus Seitenkopf und Serverantwort zählen bei gleichem Ziel nur einmal. Ketten und Kreise siehst du nur bei gemessenen Zielen. Würde der Abruf die Reihenfolge von Werten wie `?sort=b&sort=a` verändern, bleibt das Ziel ungeprüft.

Gib Sprachversionen mit vollständiger Adresse an. Site Audit vergleicht die Angaben aus HTML, Serverantwort und Sitemap. Der Rückverweis braucht den Sprachcode, mit dem sich die Ausgangsseite selbst nennt. Mit `x-default` kannst du einen Standard festlegen. Sprachverweise allein lösen keine Abrufe bei anderen Domains aus.

Eine Seite gilt nur dann als fehlend, wenn die Sitemap ihrer Domain vollständig gelesen wurde. Übersprungene Teildateien lassen diese Frage offen. HTTP und HTTPS zählen getrennt. Scheitert die Verbindung oder bleibt die Zugriffserlaubnis unklar, bleibt die Seite ungeprüft.

## Ungeprüft und bestanden unterscheiden

Öffne in den Seitendetails **Ungeprüft**. Dort siehst du, warum eine Prüfung offen bleibt. Bei einer Fehlerseite kann der Seiteninhalt fehlen, bei einem Upload die Antwortdaten. Auch die Desktopansicht kann fehlen. Die Startseite braucht keinen eingehenden Link. Bei einer Teilprüfung können verlinkende Seiten fehlen. Das Zeichen ≥ steht für eine Mindestzahl. Eine Seite mit 50.001 Bildern bleibt zum Beispiel mit ≥50.000 Bildern im Bericht.

## Zwei Crawls vergleichen

Wie schon bei Regelsatz 15 beginnt mit Regelsatz 16 eine neue Vergleichsreihe. Der Name einer Überschrift kann auch die Wortzahl und den Vergleich ähnlicher Seiten ändern. Frühere Ergebnisse bleiben erhalten. Hatte eine Seite einen Skriptfehler und wurde sie beim nächsten Lauf nicht im Browser geladen, bleibt der Befund offen. Im Vergleich siehst du Ausfälle und Änderungen der Stichprobe getrennt. Ohne Seitendetails bleiben die Zahlen erhalten, eine Behebung lässt sich daraus nicht ableiten.

Öffne **Vergleich**. Er zeigt die letzten beiden Läufe, oben wählst du andere. Du siehst, wie viele Befunde neu, behoben und unverändert sind und welche nur ein Lauf geprüft hat. Wähle eine Regel, um ihre Seiten in beiden Läufen und den nächsten Schritt zu sehen. **Linkänderungen** zeigt neue und entfernte Links. Beide Läufe behalten die Regeln, mit denen sie geprüft wurden. Ein Befund gilt nur als behoben, wenn beide Läufe dieselbe Seite unter denselben Bedingungen gemessen haben. Eine andere Quelle, ein anderes Seitenlimit oder andere Pfade sowie Regeln, die neuer sind als der ältere Lauf, erscheinen als nicht vergleichbar.

Ein gespeicherter Vergleich öffnet dieselben Laufnummern, auch wenn sie aus der Liste fallen. Für die Summen zählen nur gemeinsame Prüfungen. Neue Prüfungen sind gesondert markiert. Ändern sich die Regeln, siehst du im Verlauf des Health Scores einen Hinweis. Der Unterschied neben dem Health Score zählt nur Prüfungen, die beide Läufe haben. Andere Zahlen zeigen statt einer Null einen Strich, der Hinweis daran nennt den Grund. Der Verlauf zeigt auch in der Desktop-Ansicht die mobilen Werte.

**Strukturierte Daten beider Läufe** vergleicht den Anteil der gemessenen Seiten mit JSON-LD. Wähle einen Wert, um seine URLs zu sehen.

**HTTP-Status der geprüften URLs** in der Übersicht zählt jede Seite einmal mit ihrer letzten Antwort. Wähle 4xx oder 5xx, um die passenden Seiten zu öffnen.

## Was zuerst zählt

Die Übersicht zeigt die wichtigsten Befunde nach Gewicht. Fehler stehen vor Warnungen. Danach zählen die Google-Klicks der betroffenen Seiten in 30 Tagen, ohne Search Console die Zahl der Seiten. Neben der Liste stehen der Beleg, die wichtigsten Seiten und der nächste Schritt. Öffne eine Seite oder alle Seiten des Befunds. Mit **Aufgabe anlegen** übernimmst du ihn ins Action Center, wenn du Aufgaben anlegen darfst. Die Liste nutzt gespeicherte Ergebnisse und ändert die Bewertung nicht.

Neben den einzelnen Regeln sucht das Audit nach fünf Zusammenhängen:

- Mit Leserecht für die Search Console siehst du Risiken für das stärkste Viertel der Seiten mit Klicks auf der Hauptdomain. Es zählt der höhere Klickwert aus dem gespeicherten 30-Tage-Bericht und dem verfügbaren Vergleichszeitraum. Eine bisher zugängliche Seite fehlt jetzt (404 oder 410), schließt sich von der Suche aus oder nennt eine andere Hauptseite. Ob Google sie tatsächlich entfernt hat, bleibt offen.
- Zwei Seiten könnten sich Konkurrenz machen, wenn ihr Haupttext gleich ist und beide in der Suche erschienen sind. Ob sie zur selben Suchanfrage erschienen sind, bleibt offen.
- Im Menü fehlen Links zu mindestens zwei Seiten in einem Ordner. Der kürzeste Weg von der Startseite ist länger geworden oder fehlt. Öffne die Seite mit dem Menü, um die Links zu prüfen.
- Bei einem Adressmuster hat sich die Ladezeit auf demselben Gerät von gut auf schlecht verschlechtert. Das betrifft mindestens drei und mehr als die Hälfte der in beiden Läufen gemessenen Seiten. Du siehst die mittlere Zeit bis zur ersten Antwort oder bis zum größten sichtbaren Inhalt.
- Miteinander verlinkte Seiten ohne Weg von der Startseite bilden eine Insel. Die erste Beispielseite stammt aus der Sitemap und eignet sich als Einstieg.

Der Vergleich nutzt den letzten vergleichbaren Lauf. Bei unvollständigen Läufen, fehlenden Messungen oder fehlenden Rechten bleiben die betroffenen Fragen offen. Die einzelnen Regeln stehen trotzdem in der Liste.

## Einen Befund akzeptieren

Manche Befunde sind gewollt, zum Beispiel fehlende Beschreibungen in einem Archiv. Öffne den Befund und wähle oben rechts das Symbol **Ausnahmen**. Eine Ausnahme gilt für die ganze Website, einen Ordner oder eine einzelne Seite. Sie braucht einen Grund, zeigt, wer sie angelegt hat, und kann an einem Tag deiner Wahl enden. Alle mit Zugang zur Website sehen sie.

Eine Ausnahme für die ganze Website nimmt den Befund aus der Liste. **Ausnahmen einblenden** zeigt ihn wieder. Der Score zählt den Befund weiter, eine Ausnahme lässt eine Website also nie besser aussehen, als sie ist.

Befunde, die du früher in deinem Browser ausgeblendet hast, werden zu Ausnahmen für die ganze Website, sobald jemand mit Bearbeitungsrecht das Audit in diesem Browser wieder öffnet.

## Schwach verlinkte Seiten finden

Öffne **Links** und dann **Struktur**. Jede Zeile ist ein Ordner, jede Spalte die Zahl der Klicks von der Startseite. Umrisse zeigen den letzten vergleichbaren Lauf. Rauten markieren Seiten mit vielen Google-Klicks, auf die höchstens zwei andere Seiten verlinken. Wähle einen Ordner für seinen nächsten Schritt oder einen Balken für die Seiten dahinter.

Unter **Seiten finden** wählst du **Nur eine Quellseite** oder **Ohne Link aus dem Inhalt**. Eine Seite, die nur über das Menü erreichbar ist, verdient oft einen Link aus einem verwandten Artikel.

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
