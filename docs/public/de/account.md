# Dein Konto

## Sprache und Darstellung

Klicke oben rechts auf deine Initialen. Im Menü wählst du die Sprache und ob die Seiten hell, dunkel oder **Wie das Gerät** erscheinen. Deine Wahl gilt sofort und in jedem Browser, in dem du angemeldet bist. Neue Konten richten sich nach dem Gerät. Hast du schon hell oder dunkel gewählt, bleibt es dabei. Vor der Anmeldung kannst du nur die Sprache wählen.

Über **Mein Konto** kommst du zu **Profil** und **Sicherheit**. Je nach Zugriff siehst du **Team und Guthaben**, **Team**, **Dein Zugriff** oder **Freigegebene Berichte**. Als Betreiber siehst du auch **Betreiber**. Klicke zum Wechseln auf den Namen der Organisation. Ab acht Organisationen kannst du nach dem Namen suchen. **Abmelden** beendet diese Sitzung.

Schalte unter **Mein Konto → Profil** die Option **Guthaben im Kopf anzeigen** aus. Dann siehst du auf allen Geräten nur das Symbol.

## Passwort vergessen

Wähle **Passwort vergessen?** und gib deine E-Mail-Adresse ein. Gibt es ein Konto, erhältst du zwölf Zeichen in drei Vierergruppen. Wähle auf einem beliebigen Gerät **Ich habe schon einen Code** und gib Adresse, Code und neues Passwort ein. Groß- und Kleinschreibung, Leerzeichen und Striche spielen keine Rolle. Jeder Code gilt einmal für 24 Stunden. Nur die drei neuesten Codes sind gültig. Eine Passwortänderung entwertet alle Codes und beendet alle Sitzungen. Dein zweiter Faktor bleibt bestehen. Bereits verschickte Links gelten bis zum Ablauf.

In 24 Stunden kannst du zehn Passwortcodes je Adresse anfordern. Kann die Installation Besucher unterscheiden, sind es höchstens drei aus demselben Netz. Registrierung, Einladung und Adresswechsel zählen getrennt vom Zurücksetzen. Erreichst du eine Grenze, schau im Postfach nach einem aktuellen Code. Auf der Seite siehst du, ab wann du es wieder versuchen kannst.

Ohne E-Mail-Versand hilft der Betreiber. Prüfe als Betreiber zuerst die Identität des Kontoinhabers. Der Befehl `reset` setzt das Passwort neu, beendet die Sitzungen dieses Kontos und widerruft seine API- und MCP-Zugänge. Auch der zweite Faktor wird entfernt. Richte ihn nach der Anmeldung wieder ein.

Wähle genau einen der folgenden Befehle in einer Shell wie Bash. Setze `EMAIL` auf die Anmeldeadresse und `NEW_PASSWORD_FILE` auf den Pfad zu einer privaten Datei mit genau einer Zeile und 12 bis 128 Zeichen. Gib das Passwort weder im Befehl noch im Chat an.

**Aus dem Quellcode.** Ersetze den Beispielpfad durch das Installationsverzeichnis.

```sh
node dist/cf.mjs reset --home "$HOME/crawl/instance" --email "$EMAIL" < "$NEW_PASSWORD_FILE"
```

**Mit Docker.** Setze `IMAGE` auf die [geprüfte Image-Adresse](installation.md#fertige-images-installieren) deiner Installation. Ersetze `crawlfoundry` nur, wenn du einen anderen Volumenamen gewählt hast.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" reset --name crawlfoundry --email "$EMAIL" < "$NEW_PASSWORD_FILE"
```

Lösche die Passwortdatei nach erfolgreicher Übergabe. Verwahre keine Kopie bei der Installation.

## Zweite Anmeldung

Unter **Einstellungen → Persönlich → Sicherheit** ergänzt du dein Passwort um einen Code aus einer Authenticator-App.

- Du bekommst acht Ersatzcodes für den Tag, an dem dein Handy fehlt. Jeder gilt nur einmal. Sie werden nur einmal gezeigt, bewahre sie also außerhalb des Handys auf.
- Nach mehreren falschen Codes pausiert die zweite Anmeldung 15 Minuten.
- Ohne Handy und Ersatzcodes kann der Betreiber die zweite Anmeldung zurücksetzen. Danach meldest du dich nur mit dem Passwort an.
- Der Betreiber einer gehosteten Installation braucht die zweite Anmeldung für die Seiten unter **Einstellungen** → **Betreiber**. Auf einem eigenen Server ist sie freiwillig.

## Deine letzten Suchen

Die Suche ist kostenlos. Beim Tippen wird nichts gespeichert. Öffnest du über die Suche ein Keyword, eine gecrawlte Seite, eine Aufgabe oder einen Bericht, erscheint der Treffer unter **Zuletzt**. Du siehst die vier neuesten Einträge. Öffnest du einen erneut, rückt er nach oben. Wähle bei leerem Suchfeld einen Eintrag und drücke Entf, um ihn zu entfernen. **Verlauf leeren** löscht die Liste für diese Website.

Nur du siehst den Verlauf. Er enthält bis zu 20 Treffer je Website für 90 Tage ab dem letzten Öffnen. Solange du Zugriff hast, siehst du die aktuellen Namen. Dein persönlicher Auszug enthält Art, Kennung und Zeitpunkt des letzten Öffnens. Verbundene Programme können die Liste nicht lesen.

## Deine Chats zur Website

Nur du kannst deine Chats öffnen. Wenn du dich abmeldest, verliert der laufende Chat den Zugriff auf die Website. Wechselt die Website den Kunden, kannst du frühere Gespräche dort weder öffnen noch fortsetzen. Das gilt auch für leere Chats.

Wo der Chat eingerichtet ist, kannst du nach Backlinks, KI-Sichtbarkeit und lokalen Rankings im Zeitverlauf fragen. Du kannst gespeicherte Berichte auflisten und einzelne Kapitel besprechen. Der Chat nutzt deine Rechte für diese Website. Er kann Berichte weder exportieren noch verschicken oder freigeben.

Wenn du den Suchverlauf leerst, bleiben deine Chats erhalten. So kannst du [eine Antwort stoppen oder ein Gespräch löschen](chat.md#stoppen-und-löschen).

Der Chat ist ab Werk aus. Als Inhaber oder Admin der Organisation kannst du den [Chat einschalten](chat.md#chat-einschalten), Modelle wählen und Ausgabengrenzen festlegen.

## KI-Funktionen ausblenden

Schalte unter **Mein Konto → Profil** die Option **KI-Funktionen anzeigen** aus. Dann verschwinden auf allen deinen Geräten:

- **Mit KI fragen** und die Chatleiste
- Textvorschläge, zum Beispiel für Antworten auf Bewertungen, und das Lesen deiner ganzen Website im Wissen
- alles, womit du Agenten einrichtest, startest oder anweist

Auch der Server nimmt von dir in der App keine solchen Aufträge mehr an. Deine Chats und deine verbundene KI bleiben gespeichert. Aufgaben und Ergebnisse von Agenten kannst du weiter lesen und freigeben. KI-Sichtbarkeit und Such-Labor bleiben, weil sie messen.

Das gilt nur für dich. Andere Mitglieder und deine verbundenen Programme arbeiten wie bisher. Für die ganze Organisation schaltest du Chat und Agenten unter **Module** aus.

## Dein persönlicher Auszug

Dein Auszug enthält deine Kontodaten und Einstellungen, deine Wahl für E-Mail-Alarme, deine Chats, deine letzten Suchen und die von dir geöffneten Domains. Du erhältst nur Daten von Websites, auf die du noch zugreifen darfst. Bewahre die Datei sicher auf. Sie kann private Fragen und Antworten enthalten.

## Sitzungen

Du siehst, wo du angemeldet bist, mit Browser, System und letzter Nutzung auf die Stunde genau. Jede andere Sitzung kannst du einzeln beenden. Die aktuelle endet mit der Abmeldung. IP-Adressen zeigt Crawl Foundry nicht.

## E-Mail-Adresse ändern

1. Öffne **Einstellungen → Persönlich → Profil** und gib die neue Adresse und dein Passwort ein.
2. Gib den sechsstelligen Code aus der E-Mail an die neue Adresse hier ein. Bleib dafür angemeldet. Der Code gilt 15 Minuten. Du hast drei Versuche pro Code.

Bis dahin gilt die alte Adresse. Danach bekommt sie einen Hinweis, dass sie nicht mehr zum Konto gehört. Deine Sitzungen bleiben bestehen.

- Du kannst eine offene Änderung zurückziehen. Ein neues Passwort beendet sie auch.
- Gehört die Adresse schon zu einem anderen Konto, ändert sich nichts. Nur ihr Inhaber erfährt davon.
- Für den Adresswechsel brauchst du [E-Mail-Versand](installation.md#e-mail-versand). Dein Mailserver hat Vorrang. Hast du keinen, prüfe, ob [Connect](connect.md#e-mail-über-connect) den Code senden kann.

## Alarme per E-Mail

Unter **Mein Konto → Profil** schaltest du mit **Alarme per E-Mail** Alarme und Zusammenfassungen gemeinsam ein oder aus. In der App siehst du sie weiter. Anmeldecodes erhältst du weiterhin.

## Meldungen und Zeitpläne

Wenn Meldungen fehlen, weil sie sich nicht laden lassen, zeigt dir die Glocke einen Fehler. Lade die Seite neu, um es noch einmal zu versuchen.

Unter **Alle Aufträge → Geplant** berücksichtigen die Summen über der Liste deine Filter, auch wenn du einen Tag auswählst. Wenn du mehrere Zeitpläne auf einmal änderst, gilt die Aktion nur für markierte Zeitpläne, die du in der gefilterten Liste siehst.

## Personen einladen

Personen lädst du unter **Team** in die Organisation ein. Ein Konto brauchen sie vorher nicht, sie legen es über den Link an. Wer schon ein Konto hat, meldet sich an und tritt damit bei.

- Der Link gehört zu einer E-Mail-Adresse, gilt einmal und sieben Tage lang. Du verschickst ihn per E-Mail oder gibst ihn selbst weiter. Je Adresse geht höchstens eine E-Mail pro Minute hinaus.
- Der Zugriff gilt für alle Websites, einzelne Kunden oder einzelne Websites.

| Zugriff        | Was er erlaubt                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lesen          | Alles sehen, nichts ändern.                                                                                                                                    |
| Bearbeiten     | Zusätzlich Aufgaben bearbeiten, Audits starten, Daten im eigenen Ausgabelimit kaufen und Zeitpläne anhalten, außer dem für KI-Sichtbarkeit.                    |
| Verwalten      | Zusätzlich freigeben, Berichte versenden, endgültig löschen, wiederkehrende Käufe planen, Einstellungen ändern und Personen für die eigenen Websites einladen. |
| Kunden-Sicht   | Geteilte Berichte lesen und beantworten. Kosten und Agenten bleiben verborgen.                                                                                 |
| Nur Abrechnung | Rechnungen sehen und Guthaben aufladen, keine Websites.                                                                                                        |
| Admin          | Alles, außer über den Inhaber und andere Admins zu entscheiden.                                                                                                |

Öffne unter **Freigegebene Berichte** eine Ausgabe mit deinem eigenen Zugang. Wähle **Zustimmen** oder **Frage stellen**. Du kannst einmal zustimmen und drei verschiedene Fragen mit je bis zu 1.000 Zeichen stellen. Sendest du dieselbe Antwort zweimal, zählt sie einmal. Über öffentliche Links kannst du nur lesen.

Bricht die Verbindung ab, bleibt deine Frage auf der Seite stehen. Mit **Erneut versuchen** öffnest du den Bericht wieder. Kopiere noch nicht gesendeten Text, bevor du die Seite verlässt oder neu lädst.

Die Agentur sieht deinen Namen und deine Antworten am Bericht und bekommt eine Meldung über die Glocke. Es geht keine E-Mail raus. Endet die Freigabe, kannst du nicht mehr antworten. Bisherige Antworten bleiben für die Agentur sichtbar und stehen auch in der exportierten Berichtsliste. Löschst du dein Konto oder wird die Website gelöscht, verschwinden deine Antworten.

Werden Antworten gelöscht, laufen die Downloads der Berichtslisten für diese Website ab. Erstelle eine neue Liste mit den aktuellen Daten. Bereits heruntergeladene Dateien bleiben auf deinem Gerät.

- Es gibt genau einen Inhaber. Nur er ernennt, ändert und entfernt Admins und kann die Inhaberschaft übertragen. Erst danach kann er die Organisation verlassen.
- Admins können sich nicht gegenseitig entfernen. Alle außer dem Inhaber können selbst gehen.
- Wer verwaltet, archiviert seine Websites und Kunden. In den Papierkorb legen sie nur Inhaber und Admins. [Archivieren und löschen](closing.md).
- Wer entfernt wird, verliert den Zugriff sofort. Das Konto und andere Organisationen bleiben bestehen.

## Website-Einstellungen

Unter **Einstellungen** → **Organisation** → **Verbindungen** siehst du die Dienste und ihre Verbindungen je Website. Zeige nur Websites mit einem Problem oder ohne Verbindung, für alle Dienste oder einen einzelnen, und sortiere nach jeder Spalte. Klicke auf eine Website, um alle ihre Verbindungen neben der Liste zu sehen. Suche nach Website, Domain oder Kunde. Die Anzahl je Dienst umfasst alle passenden Websites, die du sehen darfst, auch auf weiteren Seiten. Die Übersicht nutzt gespeicherte Ergebnisse. Fehlt das Datum des letzten Erfolgs, liegt für diese Verbindung kein Erfolg vor. Braucht eine Verbindung Aufmerksamkeit, steht dabei, ob du dich neu anmelden oder den Zugriff erneuern musst. Programme mit Leserecht für Websites können `sites_connections` und `sites_card` nutzen.

Klicke auf den Stift, um eine Angabe der Website in ihrer Zeile zu ändern. Neu laden musst du nur, wenn jemand inzwischen dieselbe Angabe geändert hat. Bei der Adresse siehst du die letzte Änderung und den nächsten regulären Termin nach 30 Tagen. Innerhalb der ersten Stunde kannst du die Adresse einmal korrigieren.

Die Module sind danach sortiert, was du tun willst: recherchieren, messen, arbeiten. Ein Schalter schaltet ein Modul für die ganze Organisation aus, **Rückgängig** holt es zurück. Alle Daten bleiben. Solange **Besucher** aus ist, werden keine Besuche aufgezeichnet, diese Zeit fehlt später. Die Module zeigen, welche Zeitpläne, Abrufe, Meldungen und Agenten ruhen. Gemeinsame Zeitpläne überspringen abgeschaltete Quellen. Bereits vorgemerkte Meldungen können noch ankommen. Zeitpläne für Berichte ruhen, solange Berichte abgeschaltet sind, und laufen danach weiter. Ein einzelner Versand, der in dieser Zeit geplant war, geht nicht raus. Nur der Schalter für Agenten stoppt neue Agentenläufe in der gesamten Organisation.

Nur Inhaber können [eine Website übergeben](site-transfer.md). Wenn du eine Organisation verwaltest, erhältst du dadurch keine Betreiberrechte.
