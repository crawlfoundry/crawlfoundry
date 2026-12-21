# Connect recovery · Wiederherstellung von Connect

Status · Accepted for local verification · Zur lokalen Prüfung angenommen

## English

### Decision

The payer's cloud ledger owns the balance. A restored local installation pairs again and uses the current cloud balance. Its backup cannot increase that balance. A local spending cap is a separate control.

A cloud recovery may continue the **same ledger** for the same payer, supplier account and agreement. The controller checks the final journal against the quarantined copy, locks the original, retires it for exactly one destination and records its receipt in the successor. This handoff grants no spending rights. A fresh pairing, a complete statement verified against independently retained originals and an explicit operator approval are separate requirements. Historical payments, corrections and consumption keep their original identifiers. A retry of the same approval has no financial effect. Supplier rights and spending limits still apply.

Test credit, clones, lost sources, incomplete statements, changed bindings and gaps in the confirmed chain keep historical funds blocked. Resolve pending work on the original before taking a final backup. Upgrade an older source to the handoff-capable schema before planned recovery. A privileged operator must isolate any copies outside the controller's reach. A local database cannot attest to their absence.

[Operator procedure](../bank-statements.md) · [Handoff](../../tests/db/connect-handoff.test.ts) · [Reconciliation](../../tests/db/connect-continuation.test.ts)

## Deutsch

### Entscheidung

Das Guthaben gehört zum Buch des Zahlers in der Cloud. Nach einer lokalen Wiederherstellung stellt der Betreiber die Kopplung neu her. Maßgeblich ist der aktuelle Cloudsaldo. Ein alter lokaler Stand kann ihn weder erhöhen noch neu anlegen. Das Ausgabenlimit vor Ort bleibt getrennt.

Bei einer Wiederherstellung der Cloud darf nur **dasselbe Buch** desselben Zahlers für dasselbe Lieferantenkonto und denselben Vertrag fortgeführt werden. Der Controller vergleicht den letzten Buchungsstand mit der gesperrten Kopie, legt das Original für genau ein Ziel still und hinterlegt dort den Beleg. Zum Ausgeben braucht es weiterhin eine neue Kopplung, den vollständigen Abgleich mit unabhängig aufbewahrten Originalen und die ausdrückliche Bestätigung des Betreibers. Einzahlungen, Korrekturen und Verbrauch behalten ihre Kennungen. Eine identische Wiederholung der Freigabe ändert keinen Betrag. Einkaufsrechte und Limits gelten weiter.

Testguthaben, Klone, verlorene Quellen, unvollständige Auszüge, abweichende Zuordnungen und Lücken in der bestätigten Kette bleiben gesperrt. Vor der letzten Sicherung offene Käufe am Original klären und ältere Quellen auf einen Stand mit Übergabe aktualisieren. Der Betreiber muss weitere Kopien außerhalb des Controllers selbst vom Betrieb trennen. Die lokale Datenbank kann deren Abwesenheit nicht belegen.

[Betriebsanleitung](../de/kontoauszug.md) · [Übergabe](../../tests/db/connect-handoff.test.ts) · [Abgleich](../../tests/db/connect-continuation.test.ts)

## References · Vergleich

- [Stripe Billing](https://docs.stripe.com/billing/subscriptions/usage-based/billing-credits) separates the ledger balance from funds available for use. We preserve the ledger even while spending is suspended.
- [AWS Marketplace](https://docs.aws.amazon.com/marketplace/latest/userguide/metering-for-usage.html) deduplicates metering by customer and agreement context within an hour. Our recovery preserves original payment and usage identities across the entire history.
- [GitLab Geo](https://docs.gitlab.com/administration/geo/disaster_recovery/) requires isolating the primary and warns of missing writes. We decline to continue spending from an unverifiable copy.
