# Dein Konto

## Passwort vergessen

Wähle auf der Anmeldeseite **Passwort vergessen?**. Du bekommst einen Link, der eine Stunde und nur einmal gilt. Ein neues Passwort beendet alle Sitzungen. Ohne Mailserver wendest du dich an den Betreiber. Er selbst führt auf dem Server `node dist/cf.mjs reset` aus.

## Zweite Anmeldung

Unter **Einstellungen → Persönlich → Sicherheit** ergänzt du dein Passwort um einen Code aus einer Authenticator-App.

- Du bekommst acht Ersatzcodes für den Tag, an dem dein Handy fehlt. Jeder gilt nur einmal. Sie werden nur einmal gezeigt, bewahre sie also außerhalb des Handys auf.
- Nach mehreren falschen Codes pausiert die zweite Anmeldung 15 Minuten.
- Ohne Handy und Ersatzcodes kann der Betreiber die zweite Anmeldung zurücksetzen. Danach meldest du dich nur mit dem Passwort an.
- Der Betreiber einer gehosteten Installation braucht die zweite Anmeldung für den Admin-Bereich. Auf einem eigenen Server ist sie freiwillig.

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
