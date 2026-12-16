# Tageslimit und Kundenabrechnung

[English](../billing-report.md)

Öffne **Organisation → Guthaben**. Die lokale Demo simuliert Preise und Belege. Die Funktionen aktivieren keinen Zahlungsdienst und versenden keine Rechnung.

In der [Dokumentation zum Guthaben](../adr/0004-eur-ledger.md#deutsch) erfährst du, wie Käufe, Geschenke, Sperren und Streitfälle den verfügbaren Betrag verändern.

## Ausgaben begrenzen

Als Inhaber wählst du unter **Verbrauchsgrenzen** die Aktion **Tageslimit festlegen**. Gib den Betrag in EUR mit bis zu zwei Nachkommastellen ein. Mit einem Limit von null sperrst du neue kostenpflichtige Aufträge. Kostenlose Prüfungen bleiben möglich.

Das Limit gilt für alle Websites der Organisation. Reservierungen zählen zum UTC-Tag der Auftragsannahme. Wenn du das Limit tagsüber einrichtest, zählen frühere Abbuchungen und offene Reservierungen dieses Tages mit. Unter diese Summe kannst du das Limit nicht senken. Ab 80 % warnt die Seite. Reicht der Rest für einen neuen kostenpflichtigen Auftrag nicht aus, wird er abgelehnt. Um 00:00 UTC beginnt ein neuer Tag. Änderungen findest du unter **Aktivität**.

Für direkte Keyword-Abrufe mit eigenem Schlüssel wird der voraussichtliche Einkauf unabhängig vom Guthaben reserviert. Das gilt auch für [geplante Ranking-Prüfungen](ranking-zeitplaene.md). Nach dem Versand zählt der gemeldete Einkauf, auch wenn ein Ergebnis nicht geliefert werden konnte. Bei unklarem Beleg zählt weiter der reservierte Betrag für diesen Tag. Die separate Einkaufsgrenze des Anbieterkontos gilt zusätzlich.

## Monat auswerten

1. Lege unter **Kunden** vor dem ersten Auftrag einen Kunden an und ordne ihm eine Website zu. Öffne **Guthaben → Kundenabrechnung**.
2. Wähle Kunde und UTC-Monat. Optional gibst du einen prozentualen Aufschlag für diese Vorschau ein. Beim Kundenwechsel wird er zurückgesetzt.
3. Wähle **Monat auswerten**. Prüfe in der Aufschlüsselung die Tage, Leistungen, Preisversionen und Kostengrundlagen. Im laufenden Monat zählen die bisher abgerechneten Aufträge.
4. Wähle **Monatsabrechnung als CSV**. Die Anwendung prüft Zugriff und Beträge erneut. Bei einer Änderung siehst du die aktualisierte Vorschau und kannst den Export erneut starten.

Inhaber und Administratoren können alle benannten Kunden auswerten. Mitglieder brauchen das Abrechnungsrecht und Zugriff auf alle Kunden oder den gewählten Kunden. Der Zugriff auf eine einzelne Website reicht dafür nicht aus.

Es zählen der Kunde bei Auftragserteilung und der Zeitpunkt der Abrechnung. Die Auswertung umfasst alle abgerechneten Audits und Keyword-Aufträge des Monats, auch über die 500 Einträge im Verbrauchsverlauf hinaus. Reservierungen, Freigaben und fehlgeschlagene Aufträge bleiben außen vor. Eine spätere Zuordnung der Website verschiebt keine früheren Kosten. Die CSV enthält keine Websites, Suchanfragen, Zugangsdaten oder Lieferantenbelege.

Bei Aufträgen mit Guthaben zählt der abgebuchte Betrag. Bei vollständig gelieferten direkten Keyword-Abrufen ohne Guthaben gelten der belegte Einkaufsbetrag und der gespeicherte Wechselkurs. Unvollständige direkte Lieferungen sind ohne Betrag ausgewiesen, weil sich der Einkauf nicht sicher zuordnen lässt. Die Simulation berechnet den Aufschlag auf die ungerundete Monatssumme und rundet anschließend einmal auf volle Cent auf. Die Einzelpositionen der CSV stehen in EUR. Die letzte Zeile enthält den Aufschlag und die Summe in EUR-Cent.
