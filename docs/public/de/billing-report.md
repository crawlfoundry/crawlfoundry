# Limits und Kundenabrechnung

Mit Abrechnungszugriff öffnest du das Guthaben über die Geldbörse in der Kopfzeile oder über **Team und Guthaben → Guthaben** im Kontomenü. Oben siehst du den verfügbaren Eurobetrag oder das Guthaben beim Anbieter, umgerechnet in Euro mit dem dort hinterlegten Kurs. Den Betrag in USD nennt der Hinweis am Symbol. Bei wenig Platz siehst du nur das Symbol. Auch bei ausgeblendetem oder unbekanntem Betrag bleibt die Zahl leer. Das bedeutet nicht, dass das Guthaben aufgebraucht ist.

Unter **Guthaben** siehst du Ausgaben, Grenzen und den Anteil je Kunde. Die Abrechnung verschickt keine Rechnung und zieht kein Geld ein. [Ausgabengrenzen je Mitglied](spending.md) gelten gesondert.

## Ausgaben begrenzen

Alle zutreffenden Limits gelten gleichzeitig. Ein Kauf, der eines davon überschreitet, wird abgelehnt und nennt es. Kostenlose Prüfungen bleiben immer möglich.

| Limit          | Was zählt                                                                                | Wer es ändert                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Je Tag         | Alle Websites zusammen, von 0 bis 24 Uhr UTC. Ab 80 % erscheint eine Warnung.            | Der Inhaber mit **Tageslimit festlegen** unter **Grenzen**. Es muss den heutigen Verbrauch und offene Reservierungen abdecken.                                    |
| Je Monat       | Alle kostenpflichtigen Käufe im Kalendermonat. Vorgabe sind 50 EUR und die Zeitzone UTC. | Inhaber und Admins wählen **Monatsgrenze ändern** unter **Grenzen**. Auch beim Kauf können sie die Grenze anheben. Ein niedrigerer Wert stoppt nur weitere Käufe. |
| Anbieterkonten | Die [Limits des Betreibers](providers.md#limits) für die ganze Installation              | Der Betreiber                                                                                                                                                     |

Offene Reservierungen zählen ab der Freigabe, danach der Betrag auf dem Beleg. Fehlt ein Beleg, zählt weiter der reservierte Betrag. Geplante Rankings haben zusätzlich einen eigenen Höchstbetrag je Lauf und je Monat. Jede Änderung steht unter **Aktivität**.

[Monatsbudgets je Kunde und Website](spending.md) gelten zusätzlich. Ordne eine Website neu zu, und die Ausgabenübersicht gruppiert auch frühere Käufe nach dem heutigen Kunden. Bereits reservierte Beträge werden beim bisherigen Kunden abgerechnet.

Für Kunden- und Websitebudgets gilt das Datum des Connect-Belegs, auch wenn du das Ergebnis schon im Vormonat erhalten hast. Offene Reservierungen zählen weiter. Bereits erstellte Abrechnungen bleiben unverändert.

## Einen Monat für einen Kunden abrechnen

1. Wähle den Kunden beim Hinzufügen einer Website oder ordne ihn später im Dashboard mit **Kunden zuordnen** zu. Ordne den Kunden vor dem ersten Kauf zu, damit der Auftrag den richtigen Kunden erfasst.
2. Öffne **Kundenabrechnung** und wähle Kunde und Monat. Trage bei Bedarf einen Aufschlag ein. Mit **Aufschlag merken** gilt er für diesen Kunden auch im nächsten Monat. Ein anderer Wert für eine einzelne Abrechnung ändert die Vorgabe nicht. Kunden sehen den Aufschlag nie.
3. Wähle **Monat auswerten**. Du siehst die Kosten nach Tag, Leistung und Preisversion. Der laufende Monat enthält, was bisher abgerechnet ist.
4. Wähle **Monatsabrechnung als CSV**. Haben sich Beträge inzwischen geändert, siehst du sie zuerst.

Die Abrechnung zeigt verbuchte Ausgaben je Website. Dazu gehören Audits, Keyword- und Marktdaten, lokale Rankings, Suchvolumen je Ort und KI-Abfragen. Eine Domainprüfung ohne Website gehört zur Organisation und fehlt in der Kundenabrechnung. Fehlt bei einer KI-Abfrage der Kunde, zählt die heutige Zuordnung. Exportiere den Monat vor dem Kundenwechsel.

Es zählen nur Käufe mit abgerechnetem Betrag, und zwar am Tag der Abrechnung in UTC. Bei Käufen über dein eigenes Anbieterkonto gelten Betrag und Wechselkurs aus dem Beleg des Anbieters. Käufe über Crawl Foundry zählen mit den Cent, die dort vom Guthaben abgingen. Was der Anbieter berechnet hat, ohne brauchbare Daten zu liefern, steht als **Nicht geliefert, zahlt die Organisation**. Es zählt zu deinen Limits, aber nie zur Summe des Kunden oder zum Aufschlag. Ein offener Beleg erscheint ohne Betrag.

Der Aufschlag gilt für die genaue Monatssumme, die danach einmal auf ganze Cent aufgerundet wird. Die Datei enthält weder Websites noch Suchbegriffe oder Zugangsdaten. Inhaber und Admins sehen alle Kunden. Mitglieder brauchen das Recht auf die Abrechnung und Zugriff auf den ganzen Kunden.
