# Willkommensguthaben in verwerfbaren Tests

[English](../welcome-gifts.md)

Die Aktion ist zunächst **ausgeschaltet**. Ausschließlich in einer verwerfbaren PostgreSQL-Datenbank auf dem eigenen Rechner kann ein Testverantwortlicher sie über `welcomeGifts` in `@crawlfoundry/database/testing` erproben. Es gibt keine öffentliche Aktion, Werbung, echte Zahlung oder externe Bestellung. Die Anwendung bietet keinen Schalter zur Aktivierung. Eine gewöhnliche lokale Installation kann mit dem Testguthaben nichts kaufen. Die folgenden Bedingungen gelten nur im Test.

## Anspruch und Zahlung

1. Der Testverantwortliche setzt positive Einkaufsgrenzen in EUR-Cent für die gesamte Aktion, je Tag und je Monat. Eine Pause stoppt neue Zusagen. Die Grenzen bleiben fest und bereits finanzierte Zusagen gelten weiter.
2. Der Testverantwortliche prüft das bestätigte Konto und erzeugt einen Nachweis für die gewählte Organisation. Auf Widerspruch kann er die Entscheidung durch eine neue Prüfung ersetzen. Ein angemeldetes Mitglied mit aktuellem Abrechnungsrecht muss diese Organisation innerhalb von 15 Minuten bestätigen. Pro Person sind über alle Organisationen fünf Versuche je Stunde möglich. Im Test ersetzt die manuelle Prüfung einen externen Bot-Schutz.
3. Die erste Zusage bindet 1.000 Cent für beide Stufen. Die Organisation erhält sofort 500 Cent. Die dauerhafte Kontokennung verbindet den Anspruch über Organisationen und Zugangswege hinweg. Ein Wechsel der E-Mail-Adresse, Mitgliedschaft oder Installation schafft im selben zentralen Buchungssystem keinen weiteren Anspruch. Unverknüpfte Konten lassen sich einer Person nicht zuverlässig zuordnen.
4. Die erste bestätigte Testaufladung für dieses Konto und diese Organisation mit mindestens 1.000 Cent netto löst weitere 500 Cent aus. Zahlung und Bestätigung müssen innerhalb von 30 Tagen nach der Zusage erfolgen. Jedes Geschenk gilt 30 Tage ab seiner Buchung. Die Fristen laufen in UTC. Das gekaufte Guthaben bleibt davon unberührt.

Bis zur qualifizierenden Zahlung sind je Person und Berliner Kalendertag 200 Geschenkcent nutzbar. Offene Reservierungen zählen auch dann, wenn andere Teammitglieder sie veranlassen. Freigaben werden dem ursprünglichen Tag zugerechnet. Entfällt die qualifizierende Zahlung, gilt die Tagesgrenze wieder. Ein Streit sperrt den offenen zweiten Bonus. Bei Verlust oder Erstattung unter die Grenze wird ausschließlich der ungenutzte Teil zurückgebucht. Bei späterer Entlastung kann er bis zum ursprünglichen Ablauf wieder verfügbar werden. Das erste Geschenk bleibt bestehen. Verbrauchte Geschenke erzeugen keine Schuld.

## Einkaufsgrenze

Je zugesagtem Cent ist höchstens ein Cent Einkauf einschließlich Gebühren und Währungsreserve gedeckt. Aufträge oberhalb dieser sicheren Grenze werden abgewiesen. Für neue Zusagen und neue Auftragsreservierungen gelten getrennt die Tages- und Monatsgrenzen. Die Gesamtgrenze wird nie zurückgesetzt.

Die Rechnung trennt offene Zusagen, reservierte Aufträge, mögliche Lieferantenkosten nach Freigabe des Kundenguthabens, ungeklärte Kosten und bestätigte Einkäufe. Am Auftragsende ersetzt der offene Einkauf die Risikorückstellung. Erst ein abschließend geprüfter, eindeutig zugeordneter Testbeleg gibt eine Differenz frei. Bei Mischzahlungen wird der Geschenkanteil je Auftrag einmal aufgerundet. Ein bestätigter Einkauf ohne Kosten erfordert einen Beleg über null Cent. Alle Beträge sind simuliert.

Im Projektverzeichnis prüft `node --test --test-concurrency 1 tests/db/welcome-gifts.test.ts tests/contracts/welcome-gifts.test.ts` die isolierten Datenbanken und den lokalen Test-Checkout. Eine echte Aktion erfordert freigegebene Bedingungen, einen produktiven Identitäts- und Missbrauchsschutz, geprüfte Zahlungs- und Einkaufsnachweise sowie eine eigene Freigabe.
