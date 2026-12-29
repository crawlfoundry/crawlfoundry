# Dein Konto

## Passwort vergessen

Wähle auf der Anmeldeseite **Passwort vergessen?**. Du bekommst einen Link, der eine Stunde und nur einmal gilt. Ein neues Passwort beendet alle Sitzungen.

Ohne Mailserver hilft der Betreiber. Prüfe als Betreiber zuerst die Identität des Kontoinhabers. Der Befehl `reset` setzt das Passwort neu, beendet die Sitzungen dieses Kontos und widerruft seine API- und MCP-Zugänge. Auch der zweite Faktor wird entfernt. Richte ihn nach der Anmeldung wieder ein.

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

## Sitzungen

Du siehst, wo du angemeldet bist, mit Browser, System und letzter Nutzung auf die Stunde genau. Jede andere Sitzung kannst du einzeln beenden. Die aktuelle endet mit der Abmeldung. IP-Adressen zeigt Crawl Foundry nicht.

## E-Mail-Adresse ändern

1. Öffne **Einstellungen → Persönlich → Profil** und gib die neue Adresse und dein Passwort ein.
2. Öffne innerhalb einer Stunde den Link in der E-Mail an die neue Adresse und bestätige sie dort.

Bis dahin gilt die alte Adresse. Danach bekommt sie einen Hinweis, dass sie nicht mehr zum Konto gehört. Deine Sitzungen bleiben bestehen.

- Du kannst eine offene Änderung zurückziehen. Ein neues Passwort beendet sie auch.
- Gehört die Adresse schon zu einem anderen Konto, ändert sich nichts. Nur ihr Inhaber erfährt davon.
- Ohne [Mailserver](installation.md#e-mail-versand) lässt sich die Adresse nicht ändern.

## Personen einladen

Personen lädst du unter **Team** in die Organisation ein. Ein Konto brauchen sie vorher nicht, sie legen es über den Link an. Wer schon ein Konto hat, meldet sich an und tritt damit bei.

- Der Link gehört zu einer E-Mail-Adresse, gilt einmal und sieben Tage lang. Du verschickst ihn per E-Mail oder gibst ihn selbst weiter. Je Adresse geht höchstens eine E-Mail pro Minute hinaus.
- Der Zugriff gilt für alle Websites, einzelne Kunden oder einzelne Websites.

| Zugriff        | Was er erlaubt                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lesen          | Alles sehen, nichts ändern.                                                                                                                                    |
| Bearbeiten     | Zusätzlich Aufgaben bearbeiten, Audits starten, Daten im eigenen Ausgabelimit kaufen und Zeitpläne anhalten, außer dem für KI-Sichtbarkeit.                    |
| Verwalten      | Zusätzlich freigeben, Berichte versenden, endgültig löschen, wiederkehrende Käufe planen, Einstellungen ändern und Personen für die eigenen Websites einladen. |
| Kunden-Sicht   | Nur geteilte Berichte sehen, nie Kosten oder Agenten.                                                                                                          |
| Nur Abrechnung | Rechnungen sehen und Guthaben aufladen, keine Websites.                                                                                                        |
| Admin          | Alles, außer über den Inhaber und andere Admins zu entscheiden.                                                                                                |

- Es gibt genau einen Inhaber. Nur er ernennt, ändert und entfernt Admins und kann die Inhaberschaft übertragen. Erst danach kann er die Organisation verlassen.
- Admins können sich nicht gegenseitig entfernen. Alle außer dem Inhaber können selbst gehen.
- Wer verwaltet, archiviert seine Websites und Kunden. In den Papierkorb legen sie nur Inhaber und Admins. [Archivieren und löschen](closing.md).
- Wer entfernt wird, verliert den Zugriff sofort. Das Konto und andere Organisationen bleiben bestehen.

## Website-Einstellungen

Unter **Einstellungen** → **Organisation** → **Verbindungen** siehst du oben alle Dienste und darunter jede Website. Zeige nur Websites mit einem Problem oder ohne Verbindung, für alle Dienste oder einen einzelnen, und sortiere nach jeder Spalte. Klicke auf eine Website, um alle ihre Verbindungen neben der Liste zu sehen. Suche nach Website, Domain oder Kunde. Die Anzahl je Dienst umfasst alle passenden Websites, die du sehen darfst, auch auf weiteren Seiten. Die Übersicht nutzt gespeicherte Ergebnisse. Fehlt das Datum des letzten Erfolgs, liegt für diese Verbindung kein Erfolg vor. Braucht eine Verbindung Aufmerksamkeit, steht dabei, ob du dich neu anmelden oder den Zugriff erneuern musst. Programme mit Leserecht für Websites können `sites_connections` und `sites_card` nutzen.

Klicke auf den Stift, um eine Angabe der Website in ihrer Zeile zu ändern. Neu laden musst du nur, wenn jemand inzwischen dieselbe Angabe geändert hat. Bei der Adresse siehst du die letzte Änderung und den nächsten regulären Termin nach 30 Tagen. Innerhalb der ersten Stunde kannst du die Adresse einmal korrigieren.

Die Module sind danach sortiert, was du tun willst: recherchieren, messen, arbeiten. Ein Schalter schaltet ein Modul für die ganze Organisation aus, **Rückgängig** holt es zurück. Alle Daten bleiben. Solange **Besucher** aus ist, werden keine Besuche aufgezeichnet, diese Zeit fehlt später. Die Module zeigen, welche Zeitpläne, Abrufe, Meldungen und Agenten ruhen. Gemeinsame Zeitpläne überspringen abgeschaltete Quellen. Bereits vorgemerkte Meldungen können noch ankommen. Zeitpläne für Berichte ruhen, solange Berichte abgeschaltet sind, und laufen danach weiter. Ein einzelner Versand, der in dieser Zeit geplant war, geht nicht raus. Nur der Schalter für Agenten stoppt neue Agentenläufe in der gesamten Organisation.

Nur Inhaber können [eine Website übergeben](site-transfer.md). Wenn du eine Organisation verwaltest, erhältst du dadurch keine Betreiberrechte.
