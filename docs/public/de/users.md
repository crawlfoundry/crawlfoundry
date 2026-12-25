# Nutzer verwalten

Der Betreiber der Installation verwaltet ihre Konten. Inhaber von Organisationen verwalten nur ihr eigenes Team.

| Aktion                  | Wirkung                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sperren                 | Anmeldung, Sitzungen und Schlüssel enden sofort. Zeitpläne und Agenten dieser Person pausieren. Ihre offenen Einladungen werden zurückgezogen. Laufende Käufe werden fertig. |
| Entsperren              | Die Person kann sich mit denselben Rechten und dem zuletzt von der Organisation gesetzten Ausgaberecht wieder anmelden. Frühere Sitzungen und Schlüssel bleiben beendet.     |
| Alle Sitzungen beenden  | Die Person muss sich auf jedem Gerät neu anmelden.                                                                                                                           |
| Link für neues Passwort | Die Person bekommt einen Link per E-Mail. Er gilt eine Stunde und nur einmal. Der Betreiber sieht ihn nie.                                                                   |
| Löschen                 | Das Konto endet endgültig. Käufe, Belege und Verlauf bleiben ohne Namen und Adresse erhalten.                                                                                |
| Einladen                | Die Person bekommt per E-Mail einen Link zu einer Organisation.                                                                                                              |
| Guthaben geben          | Der Betrag geht an eine Organisation, nie an eine Person. Höchstens 500 € je Buchung.                                                                                        |

- **Zweite Anmeldung → Zurücksetzen** lässt eine Person wieder hinein, der Handy und Ersatzcodes fehlen. Das braucht einen Grund und beendet alle Sitzungen. Prüfe, ob wirklich diese Person fragt.
- Neue Konten brauchen eine Einladung, bis du [die Registrierung erlaubst](installation.md#registrierung-erlauben).
- Der Betreiber sieht Verwaltungsdaten: Organisationen, Rollen, letzte Anmeldung und Ausgaben. Passwörter, Schlüssel, IP-Adressen und verschickte Links sieht er nie.
- Der Betreiber kann sein eigenes Konto weder sperren noch löschen. Ein Inhaber wird erst gelöscht, wenn die Inhaberschaft übertragen ist.
- Passwortlinks und Einladungen brauchen einen [Mailserver](installation.md#e-mail-versand). Ohne ihn antwortet die Aktion mit `mail_unavailable`.
- Hat eine gelöschte Organisation noch gekauftes Guthaben, erscheint sie unter **Organisationen**. Erstatte den Betrag oder gib die Löschung mit einem Grund frei.
- Guthaben gibt es, sobald die Abrechnung für die Installation freigegeben ist.
- Jede Aktion wird mit Person, Zeitpunkt und Grund festgehalten. Guthaben und Einladungen stehen auch in der Aktivität der Organisation.
