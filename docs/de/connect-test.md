# Connect mit zwei lokalen Installationen prüfen

[English](../connect-test.md) · [Gesondert freigegebener Connect-Dienst](connect.md)

Der Test startet zwei getrennte Anwendungsserver und zwei temporäre PostgreSQL-Instanzen auf dem eigenen Rechner. Ein lokaler Simulator liefert Keyword-Kennzahlen. Guthaben, Preise und Belege sind fiktiv. Es entstehen keine Kosten. Nach dem Test werden beide Datenbanken entfernt.

Führe im Projektordner mit installierten Abhängigkeiten diesen Befehl aus.

```sh
node --test --test-concurrency=1 tests/contracts/connect.test.ts
```

Der Test aktiviert auf beiden Servern ausdrücklich ein eigenes Profil. In regulären Installationen bleiben die Connect-Endpunkte standardmäßig abgeschaltet. Die einfache Demo verwendet sie ebenfalls nicht. Das Beispiel umfasst eine lokale Organisation und einen ausgewählten Cloud-Zahler. Ein öffentlicher Betrieb, Weiterverkauf, Modellaufrufe, Ranking-Zeitpläne und eine Einrichtung im Browser sind nicht Teil dieses Tests.

## Ablauf

1. Der lokale Betreiber meldet sich als Eigentümer an. Die Anwendung zeigt für die Kopplung die Installationskennung, den Fingerabdruck des Schlüssels, die Funktion für Keyword-Kennzahlen und die Preisversion. Ein Eigentümer der gewählten Cloud-Organisation bestätigt den Umfang und ein Tageslimit. Die Installation signiert den einmaligen Austausch innerhalb von fünf Minuten. Die Testfreigabe gilt einen Tag. Geht die erste Antwort verloren, kann derselbe Betreiber im selben laufenden Testprofil die Aktivierung für dieselbe Organisation mit unveränderter Zustimmung innerhalb der ursprünglichen fünf Minuten wiederholen. Die Cloud bestätigt die vorhandene Einlösung. Ein Neustart verliert den flüchtigen Installationsschlüssel.
2. Der Betreiber wechselt den Schlüssel. Private Schlüssel bleiben im Arbeitsspeicher. Ein neuer Prozess, ein Klon oder eine wiederhergestellte Installation braucht eine neue Freigabe. Beide Seiten können die Kopplung widerrufen. Bei einem Ausfall gilt der lokale Widerruf sofort. Die Antwort zeigt, ob die Cloud ihn bestätigt hat.
3. Die reguläre Keyword-Funktion prüft die Workspace-Berechtigung und zeigt den Höchstpreis. Die Bestätigung reserviert das lokale Budget. Der Worker übermittelt nur Suchbegriffe, Markt, Sprache, Vorgangskennung und bestätigte Preisangaben an den zweiten lokalen Server. Dieser prüft die Signatur, die eigene Freigabe, das Tageslimit und das verfügbare Guthaben. Ein simulierter Sammelabruf kostet im Einkauf 10 Cent. Mit 40 % Connect-Aufschlag werden ausschließlich beim Cloud-Zahler 14 Cent reserviert und gebucht.
4. Der Test trennt die Verbindung nach der Buchung. Ein zweiter Worker holt den Beleg und die Messwerte anhand der Vorgangskennung ab. Eine Wiederholung löst keinen weiteren Kauf aus. Geänderte Auftragsdaten werden abgelehnt. Lokal zählen die Kosten gegen das Budget. Das lokale EUR-Guthaben bleibt unberührt. Ein aktueller eigener Messwert ist bei bestehender Berechtigung kostenlos abrufbar.
5. Der zweite Test widerruft die Freigabe während eines laufenden Abrufs. Die Cloud gibt den reservierten Betrag frei und liefert keine Daten aus. Ein Fehler führt zu keinem automatischen Wechsel der Quelle.
6. Der dritte Test setzt den Versandzeitpunkt um 24 Stunden zurück. Auch bei wiederholter Bereinigung wird der Betrag genau einmal freigegeben. Bei einer verspäteten Antwort und bei einer Wiederholung bleibt der Vorgang ungeklärt. Es erfolgt kein neuer Kauf.

Die Freigabe unter `POST /api/v1/organizations/:organizationId/connect` nutzt die reguläre Sitzungs- und Organisationsprüfung der Anwendung. Die Gegenstelle akzeptiert ausschließlich signierte Testanfragen. Das bestätigte Cloud-Guthaben bleibt vom lokalen Saldo getrennt. Bei einem Ausfall bleiben bereits gelieferte Ergebnisse im berechtigten lokalen Profil lesbar. Die Gegenstelle entfernt Messwerte bei Widerruf und bereinigt alte Ergebnisse nach 24 Stunden. Ist der Versand dann noch ungeklärt, wird die Reservierung freigegeben. Der Vorgang bleibt zur Prüfung gesperrt. Die Belege werden getrennt von den Messwerten bis zum Ende des Tests aufbewahrt.
