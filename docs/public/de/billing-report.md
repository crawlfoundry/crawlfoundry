# Limits und Kundenabrechnung

Unter **Team und Guthaben** → **Guthaben** siehst du, was deine Organisation ausgegeben hat, wie viel sie ausgeben darf und was auf jeden Kunden entfällt. Hier wird keine Rechnung verschickt und keine Zahlung eingezogen. [Was jedes Mitglied ausgeben darf](spending.md), ist eine eigene Einstellung.

## Ausgaben begrenzen

Drei Limits gelten gleichzeitig. Ein Kauf, der eines davon überschreitet, wird abgelehnt und nennt es. Kostenlose Prüfungen bleiben immer möglich.

| Limit          | Was zählt                                                                                | Wer es ändert                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Je Tag         | Alle Websites zusammen, von 0 bis 24 Uhr UTC. Ab 80 % erscheint eine Warnung.            | Der Inhaber mit **Tageslimit festlegen** unter **Verbrauchsgrenzen**. Unter den heutigen Verbrauch lässt es sich nicht senken.               |
| Je Monat       | Alle kostenpflichtigen Käufe im Kalendermonat. Vorgabe sind 50 EUR und die Zeitzone UTC. | Inhaber und Admins direkt im Kaufdialog der Keyword-Recherche, sobald das Limit erreicht ist. Ein niedrigerer Wert stoppt nur weitere Käufe. |
| Anbieterkonten | Die [Limits des Betreibers](providers.md#limits) für die ganze Installation              | Der Betreiber                                                                                                                                |

Offene Reservierungen zählen ab der Freigabe, danach der Betrag auf dem Beleg. Fehlt ein Beleg, zählt weiter der reservierte Betrag. Geplante Rankings haben zusätzlich einen eigenen Höchstbetrag je Lauf und je Monat. Jede Änderung steht unter **Aktivität**.

## Einen Monat für einen Kunden abrechnen

1. Wähle den Kunden beim Hinzufügen einer Website oder ordne ihn später im Dashboard mit **Kunden zuordnen** zu. Tu das vor dem ersten Kauf, denn Kosten bleiben beim Kunden, der zu diesem Zeitpunkt galt.
2. Öffne **Kundenabrechnung** und wähle Kunde und Monat. Für diese Ansicht kannst du einen Aufschlag in Prozent ergänzen.
3. Wähle **Monat auswerten**. Du siehst die Kosten nach Tag, Leistung und Preisversion. Der laufende Monat enthält, was bisher abgerechnet ist.
4. Wähle **Monatsabrechnung als CSV**. Haben sich Beträge inzwischen geändert, siehst du sie zuerst.

Die Abrechnung umfasst Audits, Keyword- und Marktdaten, Keyword-Ideen, lokale Rankings, KI-Abfragen, Agenten, Texte über die Firma und Vorschläge für Antworten auf Rezensionen, die aus dem Guthaben bezahlt wurden. Prüfungen einer Domain ohne Website gehören der Organisation und fehlen hier. KI-Abfragen einer Website speichern den Kunden nicht. Sie zählen immer für den Kunden, der der Website beim Öffnen der Abrechnung zugeordnet ist. Exportiere einen Monat deshalb, bevor du eine Website neu zuordnest.

Es zählen nur Käufe mit abgerechnetem Betrag, und zwar am Tag der Abrechnung in UTC. Bei Käufen über dein eigenes Anbieterkonto gelten Betrag und Wechselkurs aus dem Beleg des Anbieters. Käufe über Crawl Foundry zählen mit den Cent, die dort vom Guthaben abgingen. Was der Anbieter berechnet hat, ohne brauchbare Daten zu liefern, steht als **Nicht geliefert, zahlt die Organisation**. Es zählt zu deinen Limits, aber nie zur Summe des Kunden oder zum Aufschlag. Ein offener Beleg erscheint ohne Betrag.

Der Aufschlag gilt für die genaue Monatssumme, die danach einmal auf ganze Cent aufgerundet wird. Die Datei enthält weder Websites noch Suchbegriffe oder Zugangsdaten. Inhaber und Admins sehen alle Kunden. Mitglieder brauchen das Recht auf die Abrechnung und Zugriff auf den ganzen Kunden.
