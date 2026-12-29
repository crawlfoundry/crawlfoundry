# Erste Schritte

Crawl Foundry prüft Websites, bewahrt jeden Befund mit seinem Beleg auf und zeigt nach einer Korrektur, ob sie gewirkt hat. Diese Seite führt von der neuen Installation bis zur ersten erledigten Aufgabe.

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

## Einen Befund bearbeiten

1. Öffne im **Site Audit** einen Befund. Er nennt den Grund, die betroffenen Seiten und die Korrektur.
2. Wähle **Arbeitspaket anlegen**. Der ursprüngliche Beleg bleibt am Arbeitspaket, auch wenn die Details des Crawls ablaufen.
3. Korrigiere die Seite in deinem System und wähle **Manuell umgesetzt**.
4. Wähle **Nachprüfung starten**. Das Ergebnis vergleicht dieselbe Seite mit denselben Einstellungen. Eine fehlende Messung zählt nie als behoben.

Der Prozentwert in der Übersicht ist der Anteil der geprüften Seiten ohne Fehler. Auch bei 100 % kann es Warnungen geben. Unter **Crawls** vergleichst du zwei Läufe. **Strukturierte Daten** nennt fehlende oder widersprüchliche Felder für sechs gängige Formate. Diese Hinweise ändern den Prozentwert nicht und entscheiden nicht darüber, ob Google ein Rich-Suchergebnis zeigt.

## Exportierte HTML-Dateien prüfen

Wähle **Neuer Crawl** und **HTML-Dateien hochladen**, um Seiten vor der Veröffentlichung zu prüfen. Nimm eine einzelne Startseite oder einen Ordner mit `index.html`.

- Eine Prüfung umfasst höchstens 25 Seiten, 512 KiB je Seite und insgesamt 4 MiB.
- **Pfade vor dem Einlesen auswählen** begrenzt einen größeren Ordner. Trenne Pfade mit Kommas. Ein Stern am Ende steht für alles darunter, zum Beispiel `/shop/*`. Die Startseite bleibt immer ausgewählt.
- Skripte laufen nie. Ein Export zeigt weder HTTP-Status noch Weiterleitungen, und eine Datei, die im Export fehlt, belegt keinen defekten Link.

Verwende für die Nachprüfung dieselbe Auswahl.

## Daten verbinden

- **Übersicht → Suche** verbindet die Search Console und Google Analytics. Wähle **Mit Google verbinden** und melde dich einmal an. Danach zeigt das Fenster für beide Dienste die passende Property, und du übernimmst sie mit **Verbinden**. Fehlt ein Haken, sagt es das und holt nur diesen nach. Du kannst einen Dienst weglassen oder eine andere Property wählen.
- Öffne **Übersicht → Besucher → Monitoring einrichten**. Bietet deine Installation die [Messung über Connect](connect.md#besucher-mit-connect-messen) an, ist sie für neue Quellen vorausgewählt. Prüfe Domain und Speicherort, bevor du bestätigst. Das funktioniert auch auf `localhost`. Die übrigen Quellen findest du dann unter **Andere Optionen**. Je nach Einrichtung kannst du auf deinem Server messen oder Umami, Google Analytics, Matomo, Plausible oder Cloudflare Web Analytics verbinden.
- **Organisation → Einstellungen → Verbindungen** zeigt alle Konten mit dem letzten erfolgreichen Abruf. **Verbinden** und **Beheben** öffnen das Fenster des Dienstes an Ort und Stelle. Kommen mehrere Websites infrage, fragt es zuerst, welche.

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

## Eine Aufgabe selbst anlegen

Wähle im **Action Center** **Aufgabe anlegen**. Beschreibe die Änderung, wähle die Seite und lege fest, wer die Arbeit übernimmt. Bei einer einzelnen Seite ergänzt Crawl Foundry Titel, Klicks, Position und offene Funde. Ein Agent startet erst nach deiner Freigabe.

Hast du dieselbe Änderung auf mehreren Seiten umgesetzt, etwa auf zwei Sprachfassungen? Wähle die erste Seite. Wenn du die Aufgabe zuweisen kannst, wähle **Ich selbst**. Klicke auf **Weitere Seite hinzufügen**. Gib pro Zeile einen Pfad wie `/preise` oder eine vollständige URL derselben Website ein. Lass Suchparameter und Sprungmarken weg. Prüfe die Anzahl der Seiten und wähle **Anlegen**. Sobald alle Änderungen online sind, wähle **Als umgesetzt markieren**. Mit verbundener Google Search Console kannst du die Suchklicks für bis zu 50 Seiten gemeinsam vergleichen.

Unter **Action Center → Wirkung** siehst du die vier Werte der Google-Suche für den angezeigten Zeitraum. Der Vergleich umfasst genauso viele Tage im Zeitraum davor. Lücken im Verlauf bedeuten, dass Tageswerte fehlen. Google kann trotzdem einen Gesamtwert für den Zeitraum liefern.

## Kunden berichten

Wähle unter **Berichte** zuerst **Messstand prüfen**. Jede Quelle endet an ihrem letzten gemessenen Tag. Erstelle danach den Bericht, prüfe ihn und gib ihn frei. Gespeicherte Berichte behalten ihre Werte und Zeiträume. **Erledigte Arbeiten** zählt bestätigte Korrekturen und ihre jüngste Nachprüfung. Das Kapitel vergleicht auch die Google-Klicks 28 Tage vor und nach jeder Korrektur oder nennt den Grund, warum ein Wert noch fehlt.

- Speichere Kapitel, Reihenfolge und Design als **Vorlage** und beginne den nächsten Bericht damit. Alle Websites der Organisation können sie nutzen.
- Lade einen fertigen Bericht als HTML, CSV, Excel oder JSON herunter, und als PDF, wenn der Betreiber den [Renderer](renderer.md) eingeschaltet hat.
- Sende ihn sofort oder zu einem späteren Zeitpunkt. Adressen, die ein Agent oder ein Programm zum ersten Mal nennt, warten, bis du sie einmal bestätigst.
- Ein gelöschter Bericht bleibt 30 Tage im Papierkorb. Seine Links enden sofort und gelten nach dem Wiederherstellen wieder.

Unter **Organisation → Guthaben** findest du [die Monatsabrechnung je Kunde](billing-report.md).

## Nächste Schritte

- [Personen einladen und Rollen vergeben](users.md), [Ausgaben begrenzen](spending.md) und [Guthaben aufladen](payments.md).
- [Konto](account.md), Sprache und Erscheinungsbild ändern.
- [Einen Agenten oder ein eigenes Programm verbinden](mcp.md), über REST oder MCP.
- [Einen Fehlercode nachschlagen](errors.md).
