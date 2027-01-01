# Nutzer verwalten

Der Betreiber der Installation verwaltet ihre Konten. Inhaber von Organisationen verwalten nur ihr eigenes Team.

| Aktion                 | Wirkung                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sperren                | Anmeldung, Sitzungen und Schlüssel enden sofort. Zeitpläne und Agenten dieser Person pausieren. Ihre offenen Einladungen werden zurückgezogen. Laufende Käufe werden fertig. |
| Entsperren             | Die Person kann sich mit denselben Rechten und dem zuletzt von der Organisation gesetzten Ausgaberecht wieder anmelden. Frühere Sitzungen und Schlüssel bleiben beendet.     |
| Alle Sitzungen beenden | Die Person muss sich auf jedem Gerät neu anmelden.                                                                                                                           |
| Hinweis schicken       | Die Person fordert unter **Passwort vergessen?** selbst einen Code an. Der Hinweis enthält weder Code noch Link. Das Passwort bleibt bestehen.                               |
| Löschen                | Das Konto endet endgültig. Käufe, Belege und Verlauf bleiben ohne Namen und Adresse erhalten.                                                                                |
| Einladen               | Die Person bekommt per E-Mail einen Link zu einer Organisation.                                                                                                              |
| Guthaben geben         | Der Betrag geht an eine Organisation, nie an eine Person. Höchstens 500 € je Buchung.                                                                                        |

- **Zweite Anmeldung → Zurücksetzen** lässt eine Person wieder hinein, der Handy und Ersatzcodes fehlen. Das braucht einen Grund und beendet alle Sitzungen. Prüfe, ob wirklich diese Person fragt.
- Neue Konten brauchen eine Einladung, bis du [die Registrierung erlaubst](installation.md#registrierung-erlauben).
- Der Betreiber sieht Verwaltungsdaten: Organisationen, Rollen, letzte Anmeldung und Ausgaben. Passwörter, Schlüssel, IP-Adressen und verschickte Links sieht er nie.
- Der Betreiber kann sein eigenes Konto weder sperren noch löschen. Ein Inhaber wird erst gelöscht, wenn die Inhaberschaft übertragen ist.
- Richte für Hinweise und Einladungen einen [Mailserver](installation.md#e-mail-versand) ein oder prüfe, welche Nachrichten [Connect](connect.md#e-mail-über-connect) senden kann. Ohne bestätigte öffentliche Adresse kopierst du den Link. Gib ihn nur an die eingeladene Person weiter. Für ein neues Konto braucht sie zusätzlich einen Code per E-Mail. Ohne Versand erhältst du `mail_unavailable`.
- Hat eine gelöschte Organisation noch gekauftes Guthaben, erscheint sie unter **Organisationen**. Erstatte den Betrag oder gib die Löschung mit einem Grund frei.
- In der Cloud kannst du bei freigegebener Abrechnung Kulanzguthaben vergeben. Gib einen Grund an. Dieselbe Anfrage schreibt den Betrag nur einmal gut. Das Guthaben zählt als Geschenk und bringt keinen Umsatz.
- Jede Aktion wird mit Person, Zeitpunkt und Grund festgehalten. Guthaben und Einladungen stehen auch in der Aktivität der Organisation.

## Täglicher Betrieb

Nur als Betreiber kannst du alle Organisationen prüfen. In der Cloud brauchst du die zweite Anmeldung. Die **Übersicht** zeigt unter **Zu tun** offene Anmeldungen, Erstattungen, zu prüfende Zahlungen und Geschenke, knappe Budgets und verzögerte Aufträge. Wähle einen Eintrag, prüfe die Angaben und entscheide. Fehlt ein Ergebnis, prüfe es erneut, bevor du Entwarnung gibst.

- **Zu tun** zeigt dir auch fehlgeschlagene Testmails über Connect. Prüfe den Versand unter **Anbieter**. Meldet dein Server eine neue Version, findest du den Hinweis hier und unter **System**.
- Beim Wechsel zwischen Erstattungen oder Geschenken gibst du den Grund für jeden Fall einzeln ein. Schließt du die Ansicht nach dem Absenden, läuft die Bearbeitung weiter.
- Unter **Organisationen** siehst du bei eingerichteter Tages- oder Monatsgrenze den Verbrauch einschließlich vorgemerkter Beträge. Bei gekoppelten Installationen siehst du auch die Tagesgrenze, falls eine gilt.
- Lädt **Verkauf und Grenzen** nicht, findest du dort für jeden Anbieter die Befehle zum Stoppen auf dem Server. Führe für jeden betroffenen Kanal und Anbieter den passenden Befehl aus.
- Unter dem Restguthaben siehst du, wie viel davon noch aus Startguthaben, Bonus und Kulanz stammt. Bei einer offenen Prüfung siehst du, ob du die Adresse oder eine Erstattung prüfen sollst.
- Unter **Umsatz und Einkauf** liest du jeden Monat wie eine Rechnung. Vergleiche den Einkauf mit dem Umsatz aus bezahltem Guthaben. Läuft der Monat noch, zählt vom Vormonat nur der gleich lange Zeitraum. Einzahlungen, Restguthaben und Geschenke stehen getrennt. Für die Tageswerte gilt die Weltzeit (UTC). Der gesamte Einkauf wird einmal auf volle Cent aufgerundet. Die einzeln gerundeten Produktbeträge können zusammen etwas höher sein.
- Im Einkauf siehst du auch den Prompt Explorer und im Eigenbetrieb deine Käufe über Connect. Offene Käufe bleiben unabhängig vom Zeitraum sichtbar. Prüfe zuerst den ältesten.
- Die Tagesmail zeigt Einzahlungen nach Abzug von Erstattungen und Rückbuchungen. Wieder gutgeschriebene Beträge zählen hinzu. Die Marge sinkt um ungedeckte Beträge und bekannte Zahlungsgebühren. Ein späterer Ausgleich erhöht sie wieder. Fehlende Gebühren können die Marge zu hoch erscheinen lassen.
- Deine Monatsgrenze für OpenRouter gilt auch für Antworten aus Guthaben und Verkäufe über Connect. Fehlt der Beleg, bleibt der Höchstbetrag reserviert. Erreichst du die Grenze, prüfe zuerst die offenen Käufe. Ein Verkaufsstopp hält auch bereits reservierte Agentenanfragen vor dem Versand an.
- **Läufe und Fehler** zeigt die letzten 24 Stunden, über die Schnittstelle bis zu 31 Tage. Du siehst zuerst ungeklärte Läufe, auch ältere. Danach folgen gescheiterte Läufe und solche, die seit mindestens einer Stunde warten oder laufen. Jede Ursache zeigt die Zahl der Läufe und Organisationen, den ältesten Start und die Summe der Höchstbeträge. Öffne eine Ursache, um die Läufe durchzublättern.
- Jede Organisation hat unter **Organisationen** eine eigene Seite mit Inhaber, Mitgliedern, Websites und Zahlungen. Das Guthaben ist nach Eingezahlt, Startguthaben und Kulanz getrennt. Steht dort ein Strich, stimmt das Buch gerade nicht mit dem Guthaben überein. Du siehst auch, was gekoppelte Installationen diesen Monat verbraucht haben und wie viel offene Läufe zusammen höchstens kosten können. Guthaben schenkst du ebenfalls dort.
- Ist ein Kauf unklar, bewahre die Auftragsnummer auf. Prüfe den Beleg, bevor du erneut kaufst. Suchwörter und Website-Adressen bleiben in der Laufliste verborgen.
- Unter **Verkauf und Grenzen** stoppst du neue Verkäufe für den betroffenen Kanal und Anbieter oder mit einer Bestätigung für Cloud und Connect zusammen. Bereits versandte Aufträge werden weiter abgerechnet. Öffnen kannst du den Verkauf nur auf dem Server. Die Monatsgrenze von Connect kannst du sofort senken. Für eine Erhöhung bestätige dein Passwort und gib bei aktiver zweiter Anmeldung den Code deiner App ein.
- Der eingerichtete Mailserver schickt dir den Bericht für den Vortag. In der Cloud ist er anfangs an, im Eigenbetrieb aus. Mit dem Briefsymbol neben der Monatswahl unter **Umsatz und Einkauf** schaltest du ihn ein oder aus. Fahre darüber, um den Empfänger zu sehen. Warnungen erhältst du weiterhin.
- Ein Updatehinweis startet kein Update. Folge den [Hinweisen zum Aktualisieren](update-policy.md) auf dem Server.
