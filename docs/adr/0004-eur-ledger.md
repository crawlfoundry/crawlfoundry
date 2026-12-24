# One EUR ledger per paying organization

## English

The existing `billing.wallet` holds the projected balance and the amount reserved for orders. Each immutable `billing.ledger_event` has one or more `billing.ledger_transfer` rows. Each row moves a positive number of whole EUR cents between two accounts for the same payer and grant. Deferred constraints check the event total at commit. A correction always refers to its original hold, charge or reversal.

Only trusted database functions can post. The app and worker roles have no direct access to the ledger. `billing.test_profile()` permits simulated funds only on a disposable loopback database named `cf_test_` followed by 24 hexadecimal characters. A development installation cannot use a copied test balance. No live processor, payout or revenue recognition is enabled here.

### Admission and settlement

1. An authorized caller locks the wallet and the beneficiaries in stable order via `billing.lock_book`. A new grant supplies its beneficiary explicitly. All times are UTC Unix milliseconds. Retries reuse the same operation ID, amounts, references, versions and original timestamp. A conflicting retry fails.
2. `billing.wallet_reserve` takes the payer, source, order ID, actor, maximum, approved paid share, price version and time. The paid share is a ceiling. Eligible gifts come first in expiry order, then purchases in age order. The booking fails if the confirmed limits cannot cover the order. The Connect payer books once in the cloud. The local installation keeps a receipt.
3. `billing.wallet_settle` takes the payer, source, order ID, final charge and time. The charge cannot exceed the reservation. Unused portions return to their original grants. A reserved gift survives its expiry for that order only. An unused expired portion retires. A return during a dispute stays frozen. After a lost dispute it reduces the debt first.
4. `billing.reconciliation(team, at_ms)` compares both wallet figures with the transfers. `matched` reports agreement. `availableCents` includes the personal gift limit and excludes holds and expired gifts. Debt or a mismatch blocks new spending. `billing.tranche_state` reports a single grant before the personal limit. The time argument evaluates eligibility at that instant against current postings. Historical customer statements use a [separate usage query](../public/billing-report.md).

### Payment and gift rules

- `billing.grant_paid` receives the team, operation ID, purchase ID, beneficiary, net cents, time, gross cents, tax, fee, price version, tax version and exchange rate version. Gross equals net plus tax. The fee is recorded separately. `billing.grant_gift` receives the team, operation ID, grant reference, beneficiary, cents, time, expiry and price version.
- `billing.has_qualified_payment(beneficiary, at_ms)` tests for a single eligible purchase of at least 1,000 net cents after holds and reversals across all teams. Spending a purchase does not reduce its qualifying amount. An open or lost dispute excludes the whole purchase through `billing.payment_eligible`. `billing.qualified_paid_cents(team, at_ms)` reports the total eligible principal for one payer. The total cannot establish a first purchase.
- Until qualification, `billing.gift_remaining` counts up to 200 gift cents per beneficiary and Europe/Berlin day across payers and channels. Reservations count immediately. A release restores only the original day. Reversal of the qualifying payment restores the limit for future orders.
- Expired gift amounts stop being spendable immediately. At startup and once a minute, worker cleanup posts the free expired amount for at most one payer in a separate transaction. The first candidate rotates. A locked or inconsistent wallet can be skipped in favor of a second payer. Until cleanup, the book balance may still include the expired amount.
- A voluntary refund needs `billing.hold` before `billing.reverse`. `billing.release` clears an unused hold. A compulsory reversal can create debt against an already used purchase. `billing.reinstate` can undo only the referenced reversal. Gifts never create debt.
- Upgrades represent existing balances as opening entries without a purchase receipt. The reconciliation separates `openingCents` from `paidCents`. Unexplained reservations stop the upgrade. Opening entries never count towards payment qualification.

## Deutsch

Das bestehende Konto `billing.wallet` hält den Saldo und die Summe offener Auftragsreservierungen vor. Zu jedem unveränderlichen Vorgang in `billing.ledger_event` gehören Buchungen in `billing.ledger_transfer`. Jede Buchung verschiebt ganze EUR-Cent zwischen zwei Konten desselben Zahlers und derselben Tranche. Die Datenbank prüft die Summe beim Abschluss der Transaktion. Eine Korrektur verweist auf die ursprüngliche Sperre, Belastung oder Gegenbuchung.

Nur autorisierte Datenbankfunktionen dürfen buchen. Anwendung und Worker haben keinen direkten Zugriff. `billing.test_profile()` erlaubt simuliertes Guthaben ausschließlich in einer kurzlebigen lokalen Testdatenbank mit dem Namen `cf_test_` und 24 hexadezimalen Zeichen. Eine Entwicklungsinstallation kann einen kopierten Testsaldo nicht ausgeben. Diese Funktion aktiviert weder echte Zahlungen noch Auszahlungen oder Umsatzermittlung.

### Auftrag und Abrechnung

1. Die aufrufende Funktion sperrt über `billing.lock_book` das Konto und anschließend die begünstigten Personen in fester Reihenfolge. Bei neuen Gutschriften gibt sie die Person ausdrücklich an. Zeiten sind UTC-Millisekunden seit 1970. Bei Wiederholungen bleiben Vorgangskennung, Beträge, Bezüge, Versionen und ursprünglicher Zeitpunkt gleich. Abweichungen werden abgelehnt.
2. `billing.wallet_reserve` erhält Zahler, Quelle, Auftrag, Akteur, Höchstbetrag, genehmigten Kaufanteil, Preisversion und Zeitpunkt. Der Kaufanteil ist eine Obergrenze. Gültige Geschenke mit dem frühesten Ablauf werden zuerst eingesetzt, danach die ältesten Käufe. Reicht die Freigabe nicht aus, wird der Auftrag abgelehnt. Bei Connect bucht nur der Cloud-Zahler. Lokal bleibt ein Beleg.
3. `billing.wallet_settle` erhält Zahler, Quelle, Auftrag, endgültigen Betrag und Zeitpunkt. Die Belastung darf die Reservierung nicht übersteigen. Restbeträge gehen an die ursprünglichen Tranchen zurück. Ein gebundenes Geschenk bleibt für diesen Auftrag bis zur Abrechnung erhalten. Nicht genutzte, inzwischen abgelaufene Anteile verfallen. Bei offenem Streit bleibt eine Rückgabe gesperrt. Nach verlorenem Streit mindert sie zuerst die Schuld.
4. `billing.reconciliation(team, at_ms)` gleicht Saldo und Reservierungen mit den Buchungen ab. `matched` zeigt die Übereinstimmung. `availableCents` berücksichtigt die persönliche Geschenkgrenze, Sperren und abgelaufene Beträge. Bei einer Abweichung oder einer offenen Schuld sind neue Ausgaben gesperrt. `billing.tranche_state` zeigt eine einzelne Tranche vor Anwendung der persönlichen Grenze. Der Zeitpunkt bewertet die Gültigkeit anhand der aktuellen Buchungen. Die [monatliche Kundenabrechnung](../public/de/billing-report.md) nutzt den historischen Verbrauch.

### Zahlung und Geschenk

- `billing.grant_paid` erhält Organisation, Vorgang, Kauf, begünstigte Person, Netto-Cent, Zeitpunkt, Brutto-Cent, Steuer, Gebühr sowie Preis-, Steuer- und Kursversion. Der Bruttobetrag entspricht Netto plus Steuer. Die Gebühr wird getrennt erfasst. `billing.grant_gift` erhält Organisation, Vorgang, Geschenkbezug, begünstigte Person, Cent, Zeitpunkt, Ablauf und Preisversion.
- `billing.has_qualified_payment(beneficiary, at_ms)` prüft über alle Organisationen, ob ein einzelner berechtigter Kauf nach Sperren und Gegenbuchungen mindestens 1.000 Netto-Cent erreicht. Verbrauch mindert den anrechenbaren Kaufbetrag nicht. Bei offenem oder verlorenem Streit schließt `billing.payment_eligible` den gesamten Kauf aus. `billing.qualified_paid_cents(team, at_ms)` summiert die anrechenbaren Käufe eines Zahlers. Diese Summe reicht als Erstkaufnachweis nicht aus.
- Bis zur Freigabe berücksichtigt `billing.gift_remaining` höchstens 200 Geschenk-Cent pro begünstigter Person und Kalendertag in Europe/Berlin, über alle Zahler und Kanäle. Offene Reservierungen zählen sofort. Eine Freigabe zählt nur für den Ursprungstag. Nach Rückabwicklung des qualifizierenden Kaufs gilt die Grenze wieder für neue Aufträge.
- Abgelaufene Geschenkanteile sind sofort nicht mehr verfügbar. Beim Start und einmal pro Minute bucht der Worker in einer eigenen Transaktion den ungebundenen Rest für höchstens einen Zahler aus. Die Reihenfolge wechselt. Bei einem gesperrten oder fehlerhaften Konto prüft der Worker einen zweiten Zahler. Bis zur Ausbuchung kann der Buchsaldo den abgelaufenen Betrag noch enthalten.
- Eine freiwillige Erstattung erfordert vor `billing.reverse` eine Sperre über `billing.hold`. `billing.release` löst sie wieder. Bei einer angeordneten Gegenbuchung kann für einen bereits verwendeten Kauf eine Schuld entstehen. `billing.reinstate` hebt ausschließlich die verknüpfte Gegenbuchung auf. Geschenke erzeugen keine Schuld.
- Bei einer Aktualisierung wird bisheriges Guthaben als Anfangsbestand ohne Kaufbeleg übernommen. Der Abgleich weist `openingCents` getrennt von `paidCents` aus. Unerklärte Reservierungen stoppen die Aktualisierung. Anfangsbestände zählen nie für die Zahlungsfreigabe.

## Tests

`node --test --test-concurrency=1 tests/db/eur-ledger.test.ts`
