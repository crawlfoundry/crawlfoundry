# EUR-Kontoauszüge und Rückzahlungen

[English](../bank-statements.md)

Der Installationsbetreiber muss aktiver Eigentümer der zahlenden Organisation mit Zugriff auf alle Workspaces sein. Der Workspace dient der Berechtigungsprüfung. Die Organisation zahlt über alle Workspaces hinweg. Prüfe Cloud und Connect je Konto auf der aktiven Installation getrennt. Simulationsdatenbanken sind ausgeschlossen. Keiner der Befehle kontaktiert eine Bank, verschickt Geld oder genehmigt einen Kauf.

Prüfe Verkäufer, Vereinbarung, Konto, Originalbeleg, Wertstellung, Rechtsgrund, Steuerbehandlung und Gebühren unabhängig. Bewahre die Originale und die exakt eingereichten Dateien beim Betreiber geschützt auf. Nutze eine stabile, neutrale Transaktionskennung. Lass Namen, Kontonummern, Zahlungszugänge, Prompts und Freitext weg. Die CLI berechnet SHA-256-Prüfsummen für die Datei und jede exakte UTF-8-Kennung. Eine Prüfsumme allein bestätigt keinen Aussteller.

## Kontoauszug vergleichen

```sh
node dist/cf.mjs check-statement --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$STATEMENT_FILE"
```

Dieser Befehl liest einen konsistenten PostgreSQL-Datenstand ohne Schreibrechte. Lass `--confirm` weg. Der Kontoauszug bleibt lokal. Verwende eine UTF-8-JSON-Datei bis 2 MiB mit höchstens 5.000 gebuchten Positionen in bis zu 31 UTC-Tagen. Gib ganze EUR-Cent und UTC-Unix-Millisekunden an. `fromMs` ist eingeschlossen, `untilMs` ausgeschlossen. Im Beispiel bleiben nach einer Gebühr und einer Teilerstattung 572 Cent.

```json
{
  "organization": "10000000-0000-4000-8000-000000000001",
  "workspace": "10000000-0000-4000-8000-000000000002",
  "epoch": "10000000-0000-4000-8000-000000000003",
  "channel": "connect",
  "accountHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mode": "live",
  "currency": "EUR",
  "fromMs": 1797724800000,
  "untilMs": 1797811200000,
  "openingCents": 0,
  "closingCents": 572,
  "entries": [
    {
      "kind": "payment",
      "reference": "bank-incoming-001",
      "grossCents": 1190,
      "feeCents": 23,
      "bookedAtMs": 1797739200000
    },
    {
      "kind": "refund",
      "reference": "bank-refund-001",
      "grossCents": 595,
      "feeCents": 0,
      "bookedAtMs": 1797746400000
    }
  ]
}
```

Verwende die 64-stellige kleingeschriebene Prüfsumme des genehmigten Connect-Kontos oder des eigenen Cloud-Kontos. Trenne die Auszüge nach Zahler und Konto. Gib positive Bruttobeträge an. Eingänge und wiederhergestellte Beträge erhöhen den Saldo. Erstattungen und Rückbelastungen senken ihn. Für jede Position wird die tatsächlich angefallene Gebühr abgezogen. Nutze nur dazu passende Belege. Ergänze keine fiktiven Gebühren, Erstattungen oder Anfangssalden.

Exitcode 0 bedeutet Übereinstimmung, 2 meldet Differenzen, 1 einen Eingabe-, Zugriffs- oder Ausführungsfehler. Prüfe `unknown_account`, `missing_local`, `missing_statement`, `duplicate_statement`, `identity`, `amount`, `ledger`, `wallet` und `closing_balance` anhand der Originale. Kontrolliere `openHolds` und `debtCents` gesondert. Interne Sperren und Freigaben gehören nicht zum Kontoauszug. Einen in beiden Quellen fehlenden Vorgang kann der Abgleich nicht entdecken.

## Connect-Buch nach einer Cloud-Wiederherstellung fortführen

Hast du nur die lokale Installation wiederhergestellt, kopple sie neu. Die Cloud führt den aktuellen Saldo des Zahlers weiter. Erfasse die Zahlung keinesfalls erneut.

Auf einer wiederhergestellten `connect-cloud` muss der Controller zuerst das Original für genau dieses Ziel stilllegen und die abschließenden Bücher vergleichen. Bei verlorener Quelle, manueller Wiederherstellung, fehlender früherer Freigabe, veraltetem Journal oder abweichendem Zahler, Konto oder Vertrag bleibt das bisherige Guthaben gesperrt. Kläre offene Aufträge, Sperren und Streitfälle an der Quelle vor der letzten Sicherung. Kopple nach der Wiederherstellung beide Seiten für denselben Zahler, dasselbe Konto und denselben Vertrag neu. Gleiche die unabhängig verwahrten Bankunterlagen mit allen Originalbelegen ab.

Verwende das obige Auszugsformat mit `channel` auf `connect` und der Zielepoche in `epoch`. Ergänze `sourceEpoch` für die unmittelbar vorherige Cloud und `agreement` für die unveränderte Vertrags-UUID. Ergänze für jede gebuchte Position `id`, die ursprüngliche `paymentId` (beim Eingang identisch), `netCents`, `taxCents`, `taxVersion` und `evidenceHash` (SHA-256 der zugehörigen Originaldatei in Kleinbuchstaben). Erfasse sämtliche Eingänge, Erstattungen, Rückbelastungen und Wiedereinsetzungen seit dem ersten Eingang, auch über frühere bestätigte Wiederherstellungen hinweg. Das Periodenende muss zwischen Wiederanlauf und aktueller Zeit liegen. Die Grenze von 31 Tagen entfällt für diesen Befehl. Die Grenzen von 2 MiB und 5.000 Positionen gelten weiterhin. Passt das vollständige Buch nicht hinein, bleibt es gesperrt.

```sh
node dist/cf.mjs continue-connect-book --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$NEW_CLOUD_GRANT" --receipt "$COMPLETE_STATEMENT" --confirm
```

`continued` dokumentiert die Freigabe. Buchungen und Kaufrechte bleiben unverändert. Geht die Antwort verloren, wiederhole den Auftrag mit exakt derselben Datei und Kopplung für `same`. Prüfe die Lieferantenrechte separat. Verwende für spätere Erstattungen die neue Epoche und die ursprüngliche `paymentId`. Eine Datenbankkopie allein kann die Stilllegung aller anderen Kopien nicht belegen.

## Guthaben für eine eigenständige Cloud freigeben

Nur eine als `cloud` eingerichtete Installation darf bestätigte Unternehmenszahlungen im bestehenden EUR-Buch gutschreiben. Eigenbetrieb und beide Connect-Rollen sind ausgeschlossen. Daraus entstehen weder Lieferantenrechte noch Geschenke, Abos oder neue Rollen. Lass vor dem ersten Eingang den konkreten Unternehmensvertrag, die Verkäuferpflichten und die steuerliche Behandlung unabhängig prüfen und freigeben.

Übernimm aus dem Kontoauszug organization, workspace, epoch, accountHash, mode, currency und channel (`cloud`) in eine private JSON-Freigabe. Ergänze eine neue UUID `id`, die serverseitige Tarif-UUID `accountId`, eine positive ganzzahlige `priceVersion`, `taxVersion`, den UTC-Ablauf `expiresAtMs` und die drei verschiedenen kleingeschriebenen SHA-256-Prüfsummen der geprüften Unterlagen in `agreementHash`, `legalHash` und `taxHash`. Zahlerkonto und Tarif haben getrennte Kennungen. Verwende die Freigabe-ID als `GRANT_ID`.

```sh
node dist/cf.mjs approve-cloud-funding --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$APPROVAL_FILE" --confirm
node dist/cf.mjs credit-cloud-payment --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --receipt "$PAYMENT_FILE" --confirm
```

Führe den zweiten Befehl für jeden unten beschriebenen, endgültig gebuchten Eingang `payment` nach Prüfung des Kontoauszugs einzeln aus. Nur ein neuer Eingang nach der Freigabe kann Nettocent gutschreiben. Erfasse ihn vorher nicht mit `record-payment`. Frühere Journaleinträge, Anfangssalden, Geschenke und Testguthaben bleiben ausgeschlossen. Bei einer unterbrochenen Antwort verwende denselben Originalbeleg. Prüfe danach erneut den Kontoauszug. Dokumentiere Korrekturen auch nach Widerruf weiter mit `record-payment`. Eine Sperre oder offene Schuld verhindert neue Reservierungen. Widerrufe die Freigabe, um weitere Ausgaben und Gutschriften zu stoppen. Offene Reservierungen bleiben an den ursprünglichen Kauf gebunden.

```sh
node dist/cf.mjs revoke-cloud-funding --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --grant "$GRANT_ID" --confirm
```

## Einen geprüften Beleg erfassen

```sh
node dist/cf.mjs record-payment --home "$CF_HOME" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$DOCUMENT_FILE" --confirm
```

Dieser Befehl schreibt einen unveränderlichen Journaleintrag. Für echte Connect-Eingänge gilt die [Connect-Freigabe](connect.md#freigabe-und-zahlungseingang). Das Journal übernimmt den geprüften Eingang automatisch. Ein Cloud-Eingang mit `payment` über `record-payment` bleibt ein reiner Journaleintrag. Das Beispiel dokumentiert eine bestätigte freiwillige Erstattung von 5,95 € nach einem Kauf über 11,90 € mit vorheriger Sperre.

```json
{
  "organization": "10000000-0000-4000-8000-000000000001",
  "workspace": "10000000-0000-4000-8000-000000000002",
  "epoch": "10000000-0000-4000-8000-000000000003",
  "channel": "connect",
  "accountHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mode": "live",
  "currency": "EUR",
  "kind": "refund",
  "reference": "bank-refund-001",
  "grossCents": 595,
  "feeCents": 0,
  "bookedAtMs": 1797746400000,
  "id": "10000000-0000-4000-8000-000000000004",
  "paymentId": "10000000-0000-4000-8000-000000000005",
  "linked": "10000000-0000-4000-8000-000000000006",
  "basis": "voluntary",
  "netCents": 500,
  "taxCents": 95,
  "taxVersion": "manual-1",
  "cumulativeGrossCents": 595
}
```

Vergib pro Beleg eine neue UUID. Übernimm `paymentId` und `taxVersion` vom Original. Ohne Bezug auf eine vorherige Sperre oder einen Verlust gilt `linked: null`. Nutze bei einer verlorenen Antwort exakt dieselbe Datei erneut. `same` kennzeichnet einen bereits erfassten Beleg. Wiederhole widersprüchliche Belege nicht unter einer neuen ID.

| Beleg        | Erforderlicher Nachweis                                                                                                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment`    | Nur Cloud. Verwende `basis: "payment"`, identische `id` und `paymentId` sowie die bestätigten Brutto-, Netto-, Steuer- und Gebührenbeträge.                                                                                                                       |
| `hold`       | Dokumentiere vor einer Rückzahlung die beantragte freiwillige Erstattung oder den strittigen Betrag. Verwende `voluntary` oder `dispute`, eine eindeutige Vorgangskennung und null Gebühren. Bei einem gutgeschriebenen Kauf wird der verfügbare Anteil gesperrt. |
| `release`    | Bei Rücknahme oder gewonnenem Streitfall gib nur die zugehörige Sperre frei. Übernimm ihren Grund und ihre Beträge, setze die Gebühr auf null und verwende die UUID der Sperre als `linked`.                                                                      |
| `refund`     | Freiwillige Erstattungen benötigen die passende Sperre. Nutze `mandatory` nur bei bestätigter Verpflichtung zur Rückabwicklung.                                                                                                                                   |
| `chargeback` | Dokumentiere den bestätigten Verlust mit `dispute` und verknüpfe eine etwaige offene Sperre. Tatsächliche Streitgebühren gehören in `feeCents`.                                                                                                                   |
| `reinstate`  | Bei vollständig aufgehobener Rückbelastung nutze `dispute` und deren genaue UUID als `linked`. Eine vorherige Erstattung bleibt bestehen.                                                                                                                         |

Gib bei Erstattungen und Rückbelastungen in `cumulativeGrossCents` den danach erreichten gesamten Bruttobetrag abzüglich aufgehobener Rückbelastungen an. Erfasse nur die neue Differenz. Ein wiederholter Gesamtstand führt zu keinem weiteren Abzug. Aus dem ursprünglichen Netto-Brutto-Verhältnis und der Gesamtsumme ergibt sich die gerundete Nettokorrektur. Der Rest ist Steuer. Übersteigt eine verpflichtende Rückbuchung das freie Kaufguthaben, sperrt eine Schuld weitere Ausgaben. Laufende Aufträge können abschließen. Übrige Reservierungen tilgen zuerst die Schuld. Kläre unbekannte Aufteilungen, mehrdeutige Zuordnungen und abweichende Salden vor jeder weiteren Buchung.
