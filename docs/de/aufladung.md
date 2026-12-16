# Testguthaben, Erstattungen und Streitfälle

Diese Übung läuft in einer lokalen Demo mit einer eigenen temporären Datenbank. Alle Beträge einschließlich Steuer und Gebühren sind erfunden. Es gibt keinen externen Zahlungsvorgang. In der normalen Installation bleibt die Funktion aus.

## Eine Aufladung prüfen

Baue die Webanwendung und starte anschließend die Demo im Projektordner.

```sh
corepack pnpm build
corepack pnpm demo --simulate-payments
```

Öffne die im Terminal ausgegebene lokale Adresse. Wähle **Demo öffnen** und anschließend **Organisation → Guthaben**. Wer einen Zugang zum Rechner hat, kann ein Demoprofil wählen. Nutze ausschließlich Beispieldaten. Mit Strg+C entfernst du die temporäre Demo einschließlich aller Testbelege.

1. Wähle unter **Testguthaben aufladen** beispielsweise 20 € netto und öffne **Aufladung prüfen**. Mit der Teststeuer ergibt sich ein Gesamtbetrag von 23,80 €. Der erste Schritt erzeugt nur einen befristeten Testauftrag.
2. Prüfe Organisation, Betrag und Gültigkeit. Über **Testzahlung bestätigen** löst die bestellende Person die Simulation aus. Erst ein geprüfter Zahlungsbeleg schreibt die 20 € gut. Die Testgebühr wird getrennt ausgewiesen.
3. Fehlt die Antwort, rufe denselben Auftrag ab und prüfe den Beleg. Eine erneute Zustellung derselben Bestätigung erhöht den Saldo kein zweites Mal. Bei einem widersprüchlichen Beleg bleibt die bisherige Buchung erhalten.

## Den Saldo nachvollziehen

Als Inhaber kannst du den verfügbaren Anteil einer Aufladung ganz oder teilweise zur Erstattung vormerken. Bis zur Entscheidung ist er gesperrt. Bei einer Ablehnung wird er wieder verfügbar. Eine bestätigte Nettoerstattung von 2,15 € lässt in diesem Beispiel 17,85 € vom Kauf. Der Bruttobetrag der Erstattungen wird insgesamt auf Cent umgerechnet, damit bei vielen Teilbeträgen am Ende kein Rundungsrest bleibt.

Ein offener Streit sperrt das verbleibende Kaufguthaben. Bereits verbrauchte Beträge können bei einem verlorenen Streit eine Schuld hinterlassen. Wird die Entscheidung später aufgehoben, berücksichtigt die Gutschrift bereits erstattete Beträge. Prüfe den Beleg nach jedem Schritt und vergleiche ihn mit dem verfügbaren Guthaben. Ein abgelehnter Abruf, ein zurückgegebener Restbetrag und eine Rückzahlung sind unterschiedliche Vorgänge.

Für den Test mit fiktiven Keyword-Aufträgen kannst du beide Schalter zusammen verwenden. Die [monatliche Kundenabrechnung](kundenabrechnung.md) zeigt den Verbrauch getrennt von Aufladungen.

```sh
corepack pnpm demo --simulate-payments --simulate-keywords
```

## Betriebsgrenze

Der interne Simulator erzeugt signierte Testbelege. Der Empfänger prüft Zeitfenster, Konto, Testmodus, Preis- und Steuerversion sowie den zugehörigen Auftrag. Eine vor der Zahlung eintreffende Erstattung wartet auf die Bestätigung. Dieser Test bietet weder eine öffentliche Zahlungsschnittstelle noch eine produktive Kasse.
