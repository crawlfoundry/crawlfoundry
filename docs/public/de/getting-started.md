# Erste Schritte

Lege eine Website an, starte die erste Prüfung und prüfe eine Korrektur.

## Zurück zu deinen Eingaben

Wenn deine Anmeldung abläuft, melde dich im selben Tab mit demselben Konto an. Öffne auf derselben Website wieder die Aufgabe, Anweisung, Unterlage, den Firmentext oder Chat. Dort kannst du weiterschreiben. Speichern oder Abmelden löscht den Entwurf. Beim Neuladen kann er verloren gehen. Gib hier keine Kennwörter, Schlüssel oder Codes ein.

Wenn du die Installation betreibst, kannst du beim Erstellen, Planen oder Senden eines Berichts **Eigener Mailserver** wählen. Die Einrichtung öffnet sich im selben Fenster. Mit dem Zurück-Pfeil kommst du wieder zu deinem Entwurf.

Wenn du in einem Fenster [Guthaben auflädst](spending.md#beim-kauf-aufladen), mehr Budget anfragst oder den Zugriff eines Programms änderst, kommst du mit dem Zurück-Pfeil oder der Escape-Taste zu deinem Entwurf zurück.

Wenn beim Schließen Eingaben verloren gehen würden, wählst du unten im Fenster **Weiter bearbeiten** oder **Verwerfen**. Die Escape-Taste behält deine Eingaben.

## Bevor du beginnst

[Installiere Crawl Foundry](installation.md) oder melde dich an einer bestehenden Installation an. Wenn du es online auf deinem Server neu installierst, sind öffentliche Crawls eingeschaltet. Eine Kontaktadresse ist freiwillig. Sind Crawls beim Start der ersten Prüfung aus, zeigt dir die Einrichtung als Betreiber den Befehl `crawler --enable` zum [Einschalten](installation.md#öffentliche-websites-crawlen). Du kannst jederzeit [exportierte HTML-Dateien prüfen](#exportierte-html-dateien-prüfen).

## Den ersten Crawl starten

Als Betreiber kannst du am Ende der [Einrichtung](installation.md#deine-installation-einrichten) eine Website anlegen. **Prüfung starten** führt dort nur eine kostenlose Prüfung aus. Steht auf der Schaltfläche **Website anlegen**, wird die Website gespeichert und die Prüfung wartet.

Darfst du in deiner Organisation Websites hinzufügen, siehst du beim Einstieg **Deine erste Website**. Gib eine Domain ein, die du prüfen darfst. Für bis zu 2.000 Seiten zeigt die App vor dem Start den Höchstpreis. Mit **Prüfung starten** bestätigst du das Angebot. Ist die Prüfung nicht verfügbar oder reicht das Guthaben nicht, kannst du mit **Website hinzufügen** zunächst nur die Website speichern.

So startest du bei weiteren Websites.

1. Wähle im Dashboard **Website hinzufügen** und gib die Domain ein. Wähle den Kunden, falls die Website zu einem gehört.
2. Die erste Prüfung öffnet sich automatisch. Wähle **Neuer Crawl**. Du findest die Prüfung auch unter **Site Audit**. Prüfe das Seitenlimit und wähle **Crawl starten**. Vorher läuft nichts.
3. Verfolge die Live-Ansicht oder verlasse die Seite. Der Crawl läuft auf dem Server weiter. Du kannst ihn jederzeit [abbrechen](site-audit.md#wenn-ein-crawl-vorzeitig-endet).

Der Crawler beachtet die robots.txt und ruft nur öffentliche Adressen ab. Die [Anleitung für öffentliche Websites](public-https.md) erklärt Grenzen, Zeitpläne und was der Crawler sendet.

## So findest du dich zurecht

Der letzte Teil des Pfads oben ist der Seitentitel. Über die Teile davor gehst du zurück. Darunter findest du links Reiter oder Filter und rechts die Werkzeuge. Zeige auf ein Symbol, um seinen Namen zu sehen. Bei wenig Platz findest du weitere Werkzeuge unter **…**.

Auf einer Website findest du rechts neben dem Titel **Suchen**, die Glocke für **Meldungen**, **Hilfe**, **Problem melden** und **Konto**. Mit Abrechnungszugriff siehst du neben der Suche auch das [Guthaben](billing-report.md). Deine Initialen öffnen das [Kontomenü](account.md).

Mit **Strg K** oder am Mac **⌘ K** springst du in die [Suche](chat.md#suchen). **Mit KI fragen** steht zuerst. Die Suche findet Bereiche, Einstellungen, Websites, Keywords, geprüfte Seiten, Aufgaben und Berichte. Pfeiltasten wählen einen Treffer, die Eingabetaste öffnet ihn. **Alle Treffer ansehen** öffnet am rechten Rand eine Leiste mit Treffern nach Art. Sie bleibt offen, während du sie abarbeitest. Am linken Rand ziehst du sie breiter, **Esc** schließt sie. Bevor du tippst, siehst du, [was du zuletzt geöffnet hast](account.md#deine-letzten-suchen).

Am Handy öffnet die Lupe die Suche. Der Pfeil neben dem Titel führt zurück. Andere Websites, Hilfe und **Problem melden** findest du unter **Mehr**.

## Alle Websites im Blick

Das Dashboard zeigt deine Websites unter **Websites**. **Dienste** stellt sie als Tabelle dar, mit einer Zeile je Website und einer Spalte je Dienst. Im Site Audit siehst du den Health Score und die Veränderung zum vorigen Lauf. Die anderen Spalten zeigen, wie viele Suchbegriffe in den ersten zehn Treffern stehen, welcher Anteil der KI-Antworten dich nennt, wie viele Seiten noch Arbeit brauchen, wie viele Domains auf dich verweisen und wie viele Berichte fertig sind. Für die KI-Antworten zählen die 30 Tage bis zur letzten Messung. Entwürfe und gelöschte Berichte zählen nicht.

Unter jedem Wert siehst du laufende und wartende Aufträge sowie offene Probleme. Nach einer erfolgreichen Wiederholung verschwindet der zugehörige Fehler hier. Im Auftragsverlauf bleibt er erhalten. Ein Klick öffnet genau diese Aufträge. Ein Strich heißt, dass kein Wert vorliegt. Zeige darauf für den Grund oder öffne den Bereich. **Braucht dich** und **In Arbeit** filtern die Websites.

## Einen Befund bearbeiten

1. Öffne im **Site Audit** einen Befund. Er nennt den Grund, die betroffenen Seiten und die Korrektur.
2. Wähle **Arbeitspaket anlegen**. Der ursprüngliche Beleg bleibt am Arbeitspaket, auch wenn die Details des Crawls ablaufen.
3. Korrigiere die Seite in deinem System und wähle **Manuell umgesetzt**.
4. Wähle **Nachprüfung starten**. Das Ergebnis vergleicht dieselbe Seite mit denselben Einstellungen. Eine fehlende Messung zählt nie als behoben.

Der Prozentwert in der Übersicht ist der Anteil der geprüften Seiten ohne Fehler. Auch bei 100 % kann es Warnungen geben. Unter **Crawls** vergleichst du zwei Läufe. **Strukturierte Daten** nennt fehlende oder widersprüchliche Felder für sechs gängige Formate. Diese Hinweise ändern den Prozentwert nicht und entscheiden nicht darüber, ob Google ein Rich-Suchergebnis zeigt.

## Exportierte HTML-Dateien prüfen

Wähle **Neuer Crawl** und **HTML-Dateien hochladen**, um Seiten vor der Veröffentlichung zu prüfen. Nimm eine einzelne Startseite oder einen Ordner mit `index.html`.

- Eine Prüfung umfasst höchstens 25 Seiten, 512 KiB je Seite und insgesamt 4 MiB.
- Die App hat zehn Sekunden zum Einlesen der HTML-Dateien. Dauert es länger, wähle weniger Seiten aus. Ein Ordner zählt als ein Import. Zusammen mit [Dateien für das Wissen](mcp-knowledge.md#eine-datei-senden) sind sechs Importe pro Minute je Person und Organisation möglich. Ist der Import ausgelastet, versuche es nach fünf Sekunden erneut.
- **Pfade vor dem Einlesen auswählen** begrenzt einen größeren Ordner. Trenne Pfade mit Kommas. Ein Stern am Ende steht für alles darunter, zum Beispiel `/shop/*`. Die Startseite bleibt immer ausgewählt.
- Skripte laufen nie. Ein Export zeigt weder HTTP-Status noch Weiterleitungen, und eine Datei, die im Export fehlt, belegt keinen defekten Link.

Verwende für die Nachprüfung dieselbe Auswahl.

## Daten verbinden

- **Übersicht → Suche** verbindet die Search Console und Google Analytics. Wähle **Mit Google verbinden** und melde dich einmal an. Danach zeigt das Fenster für beide Dienste die passende Property, und du übernimmst sie mit **Verbinden**. Fehlt ein Haken, sagt es das und holt nur diesen nach. Du kannst einen Dienst weglassen oder eine andere Property wählen.
- Öffne **Übersicht → Besucher → Monitoring einrichten**. Bietet deine Installation die [Messung über Connect](connect.md#besucher-mit-connect-messen) an, ist sie für neue Quellen vorausgewählt. Prüfe Domain und Speicherort, bevor du bestätigst. Das funktioniert auch auf `localhost`. Die übrigen Quellen findest du dann unter **Andere Optionen**. Je nach Einrichtung kannst du auf deinem Server messen oder Umami, Google Analytics, Matomo, Plausible oder Cloudflare Web Analytics verbinden.
- **Einstellungen → Organisation → Verbindungen** zeigt alle Konten mit dem letzten erfolgreichen Abruf. **Verbinden** und **Beheben** öffnen das Fenster des Dienstes an Ort und Stelle. Kommen mehrere Websites infrage, fragt es zuerst, welche.

Bei einem externen Analytics-Konto prüfst du den Zugang mit **Nochmal prüfen** oder ersetzt ihn mit **Neu verbinden**. Bei Connect beendet eine neue Kopplung die bisherige Messung. [Prüfe vor dem Neustart, welche Daten erhalten bleiben](connect.md#käufe-anhalten-messung-beenden-oder-neu-starten).

Die Übersicht zeigt zunächst gespeicherte Daten. Wenn du die Quelle aktualisieren darfst, kann die offene Besucheransicht automatisch neue Werte abrufen. Fehlende Werte im [gewählten Zeitraum](periods.md) holst du mit **Verlauf abrufen**.

Der **Tagesabruf** läuft auf dem Server, auch bei geschlossenem Browser. Für neue externe Konten aktiviert ihn die Einrichtung nach dem ersten erfolgreichen Abruf. Bei der Messung über Connect und beim eingebauten Tracking schaltest du ihn unter **Verbindung** selbst ein. Nach einem Wechsel des Google-Kontos oder einer Wiederherstellung braucht er eine neue Bestätigung.

**Weggefallen** in der Tabelle der Google-Suche zeigt Suchanfragen oder Seiten, die im Zeitraum davor Klicks brachten und jetzt keine mehr. Unter der Tabelle steht, wie viele deiner Klicks die gelisteten Suchanfragen erklären, denn seltene nennt Google nicht.

**Google-Index** im **Site Audit** überwacht bis zu 50.000 Seiten der Website. Ein Verwalter wählt dafür zuerst **Überwachung starten**. Das ist kostenlos und zeigt, welche Seiten im Index sind, warum andere fehlen und was sich verändert hat. Google erlaubt 2.000 Prüfungen je Property und Tag, ein voller Durchgang über 50.000 Seiten dauert deshalb etwa einen Monat. Neue Seiten kommen zuerst, Seiten mit Klicks werden jede Woche geprüft. Eine Seite gilt erst nach einer zweiten Prüfung an einem anderen Tag als herausgefallen. **Sofort prüfen** fragt Google nach bis zu 25 Seiten auf einmal. Ein Hinweis meldet herausgefallene Seiten.

## Keywords und Rankings untersuchen

Bezahlte Daten brauchen ein Konto der Installation oder dein Guthaben. Jeder Kauf zeigt vorher seinen Höchstpreis.

- [Keywords finden](keyword-discovery.md) aus eigenen Daten, Vorschlägen und bezahlten Quellen.
- [Rankings messen](rankings.md), einmalig oder nach Zeitplan, auch [für mehrere Orte einer Stadt](area-tracking.md).
- [Eine Domain nachschlagen](domain-overview.md) samt ihrer Links.
- [Jede Domain, Marke oder Frage prüfen](tools.md), ohne eine Website anzulegen.
- [Antworten von KI-Systemen verfolgen](visibility.md).

## Den Plan verfolgen

Unter **Action Center → Plan** öffnet sich standardmäßig das **Board**. Die fünf Spalten heißen **Zu prüfen**, **Geplant**, **In Arbeit**, **Live schalten** und **Erledigt**. Scrolle in einer Spalte, um weitere Karten zu laden. Bei wenig Platz wählst du eine Spalte unter **Bereich im Plan**.

- Klicke auf eine Karte, um die Aufgabe zu öffnen. Zurück geht es zur selben Karte.
- Wähle **Agent starten** oder ziehe die Karte nach **In Arbeit**, um den Preis zu prüfen. Wähle **Ergebnis prüfen** oder ziehe die Karte nach **Erledigt**, um das Ergebnis zu sehen. Beide Schritte brauchen deine Bestätigung.
- Wechsle neben den Reitern zwischen **Board** und **Liste**. Dein Browser merkt sich die Wahl. Ein Link zur Liste oder zu einer Aufgabe öffnet die Liste. Die gewählte Aufgabe steht neben ihrer Zeile.

## Websites und Aufträge im Blick behalten

Unter **Einstellungen → Website → Keywords und Tracking** legst du Gerät, Ort, Tiefe und bis zu 100 Ausschlusswörter fest. Die Recherche nutzt diese Wörter, solange du keinen eigenen Ausschluss angibst. Bestehende Messungen bleiben unverändert.

Unter **Allgemein** kannst du mit den nötigen Rechten eine leere Website über **Domain korrigieren** berichtigen. Private Chats und Chatbelege verhindern eine Korrektur. Löschst du einen bezahlten Chat, bleibt der Beleg erhalten. Bei einer Korrektur verlieren verbundene Programme den Zugriff und die Kaufrechte für diese Website. Für einen Umzug legst du eine neue Website an und überträgst die Keywords per Export und Import.

Du kannst die Website erst übergeben oder endgültig löschen, wenn alle Chats abgerechnet sind.

Wähle in der Übersicht den Vorzeitraum oder das Vorjahr. Für die Search Console kannst du bis zu 90 Tage mit dem Vorjahr vergleichen. Fehlen vergleichbare Daten, bleibt die Spalte leer. Auch im Export bleiben fehlende Messwerte leer. Eine gemessene Null bleibt eine Null. Unter **Besucher** exportierst du alle gelieferten Zeilen der gewählten Tabelle oder die Seiten im Bereich Verhalten. Die Suche exportiert alle Treffer deines Filters. Google liefert höchstens 50.000 Zeilen je Tag und Suchtyp.

Unter **Dienste** öffnet jeder Status die passenden Aufträge der letzten 30 Tage. Ein Warnzeichen am Wert bedeutet „Nur teilweise geliefert“. Zeige auf den Strich, um zu erfahren, warum ein Wert fehlt. Unter **Websites** bestimmt der gewählte Zeitraum, welche fertigen Agentenläufe du siehst. Läuft ein Agent noch oder wartet er auf dich, zählt er auch bei einem früheren Start mit. Klicke auf eine Zahl, um die Läufe zu sehen.

Unter **Alle Aufträge** kannst du nach Verbindung oder eigenem Agenten filtern und die Adresse wieder öffnen. Öffnest du Agentenläufe vom Dashboard aus, siehst du auch nach einem Statuswechsel nur Agentenläufe. Die Filter für Organisation und Website gelten auch für **Geplant** und die Zahl der aktiven Zeitpläne.

Über **Lauf öffnen** kommst du zum Ergebnis oder zum einzelnen Lauf. Der Beleg bleibt separat erreichbar. Markiere Aufträge und bestätige den Abbruch. Bereits versendete Anfragen kosten wie vereinbart. Bei der Recherche zahlst du nur für Antworten.

## Eine Aufgabe selbst anlegen

Wähle im **Action Center** **Aufgabe anlegen**. Beschreibe die Änderung, wähle die Seite und lege fest, wer die Arbeit übernimmt. Bei einer einzelnen Seite ergänzt Crawl Foundry Titel, Klicks, Position und offene Funde. Ein Agent startet erst nach deiner Freigabe.

Hast du dieselbe Änderung auf mehreren Seiten umgesetzt, etwa auf zwei Sprachfassungen? Wähle die erste Seite. Wenn du die Aufgabe zuweisen kannst, wähle **Ich selbst**. Klicke auf **Weitere Seite hinzufügen**. Gib pro Zeile einen Pfad wie `/preise` oder eine vollständige URL derselben Website ein. Lass Suchparameter und Sprungmarken weg. Prüfe die Anzahl der Seiten und wähle **Anlegen**. Sobald alle Änderungen online sind, wähle **Als umgesetzt markieren**. Mit verbundener Google Search Console kannst du die Suchklicks für bis zu 50 Seiten gemeinsam vergleichen.

Unter **Action Center → Wirkung** siehst du die vier Werte der Google-Suche für den angezeigten Zeitraum. Der Vergleich umfasst genauso viele Tage im Zeitraum davor. Lücken im Verlauf bedeuten, dass Tageswerte fehlen. Google kann trotzdem einen Gesamtwert für den Zeitraum liefern.

## Kunden berichten

Wähle unter **Berichte** zuerst **Messstand prüfen**. Jede Quelle endet am letzten gemessenen Tag. Erstelle den Bericht, prüfe ihn und gib ihn frei. Gespeicherte Berichte behalten ihre Werte und Zeiträume.

Wähle beim Erstellen **Erledigte Arbeit**, wenn du zeigen möchtest, was du im Zeitraum erledigt hast und welche Schritte noch offen sind. Die Tabelle nennt je Aufgabe die Nummer, das Thema und eine betroffene Seite, sofern bekannt. Sie zeigt die letzte vergleichbare Nachprüfung und vergleicht die Google-Klicks für je 28 Tage vor und nach der Änderung, sobald das Ergebnis vorliegt. Kosten, Namen und interne Texte bleiben privat. Ohne Einträge entfällt das Kapitel auch im PDF.

- Speichere Kapitel, Reihenfolge und Design als **Vorlage** und beginne den nächsten Bericht damit. Alle Websites der Organisation können sie nutzen.
- Lade einen fertigen Bericht als HTML, CSV, Excel oder JSON herunter, und als PDF, wenn der Betreiber den [Renderer](renderer.md) eingeschaltet hat.
- Sende den Bericht sofort oder plane den Versand. Nutze deinen Mailserver oder, falls verfügbar, [Connect](connect.md#kundenberichte). Dafür braucht Connect eine bestätigte öffentliche Adresse und die Zustimmung des Empfängers. Bestätige neue Empfänger, die ein Agent oder Programm vorschlägt, in der App.
- Ein gelöschter Bericht bleibt 30 Tage im Papierkorb. Seine Links enden sofort und gelten nach dem Wiederherstellen wieder.

Unter **Team und Guthaben → Guthaben** findest du [die Monatsabrechnung je Kunde](billing-report.md).

## Nächste Schritte

- [Suche und Website-Chat](chat.md) erklärt Tastenkürzel, Rechte und Kosten.
- [Wissen sammeln und Texte prüfen](knowledge.md) mit bestätigten Angaben aus deiner Website.
- [Personen einladen und Rollen vergeben](users.md), [Ausgaben begrenzen](spending.md) und [Guthaben aufladen](payments.md).
- [Konto](account.md), Sprache und Erscheinungsbild ändern.
- [Einen Agenten oder ein eigenes Programm verbinden](mcp.md), über REST oder MCP.
- [Einen Fehlercode nachschlagen](errors.md).
