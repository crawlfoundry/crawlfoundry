# Eine Anweisung mit Cloud-Guthaben bestellen

Der Auftrag `maker_instruction` ist standardmäßig gesperrt. Er liefert einen Vorschlag zur manuellen Prüfung für genau ein Arbeitspaket. Es gibt keinen Zeitplan und keine automatische Veröffentlichung. Die Funktion ist nur über die API verfügbar. Connect bleibt gesperrt.

## Voraussetzungen

Die Cloud-Installation braucht belegtes Guthaben, eine aktive [Verkäuferfreigabe](agent-contract.md) für genau diese Website und ein getestetes Modellkonto. Nur der getrennte Agentenprozess mit der Datenbankrolle `cf_agent` darf den Auftrag ausführen. Der Typ `content_maker` muss aktiv und mit dem fest freigegebenen Modell dem aktuellen Arbeitspaket zugewiesen sein. Der Auftrag setzt ein Ziel voraus. Nur ein aktiver Inhaber mit Zugriff auf alle Websites der Organisation darf bestellen.

## Angebot prüfen

Rufe `POST /api/v1/workspaces/{workspaceId}/tasks/{packageId}/cloud-instruction` mit der angemeldeten Sitzung, aktuellem Zugriffsstand und dem JSON-Objekt `{"quote":true}` auf. Dieser Aufruf überträgt keine Aufgabe an das Modell und reserviert nichts.

Zeige vor der Entscheidung den Zahler, die Website, die Version des Arbeitspakets, Modell, Preise pro Million Eingabe- und Ausgabetokens in USD, Eurokurs, 50 % Aufschlag, verfügbares Budget, Höchstbetrag und Gültigkeit. Ein Aufruf erlaubt höchstens 1.024 Ausgabetokens. Bereits vorliegende Vorschläge brauchen keinen neuen Auftrag. `freeReuse` ist bei einem neuen Angebot null. Der Höchstbetrag ist durch die Verkäuferfreigabe, den Aufgabenrahmen und 500 Eurocent begrenzt. Das Angebot gilt höchstens fünf Minuten.

Zeige auch das Ziel, die Abnahmekriterien sowie die geprüften Originale der Modellbedingungen und Kundenhinweise. Vergleiche deren SHA-256-Werte mit `modelHash` und `disclosureHash`. Fehlen die Dokumente oder stimmen die Werte nicht überein, brich ab. Nur Ziel und Abnahmekriterien gehen mit der festen Anweisung an das Modell. Entferne vertrauliche Inhalte dort vor dem Angebot.

## Einmal bestätigen

Sende erst nach ausdrücklicher Zustimmung zur Zahlung und zur Modellübertragung an denselben Pfad die unveränderten Felder `proof`, `expiresAt`, `maximumCents`, `modelHash` und `disclosureHash` sowie `confirmed: true`, `allowModelTransfer: true` und eine neue UUID als `key`. Verwende bei einer Übertragungsstörung denselben Schlüssel und dieselben Felder. `requested` und `same` bestätigen den Startwunsch. Bei einem Konflikt prüfe zuerst den Stand des Arbeitspakets und ausstehende Reservierungen. Keine automatische Neubestellung.

Der Agent reserviert nach erneuter Prüfung den Höchstbetrag. Nur ein gespeicherter Vorschlag mit passendem Originalbeleg belastet das Guthaben. Der Preis ist der belegte USD-Betrag zum bestätigten Kurs einschließlich Aufschlag, einmal auf volle Eurocent aufgerundet. Der Rest wird freigegeben. Bei ungeklärter Annahme bleibt der Betrag bis zum [Belegabgleich](agent-key.md) reserviert. Lieferantenkosten ohne Vorschlag trägt der Betreiber.
