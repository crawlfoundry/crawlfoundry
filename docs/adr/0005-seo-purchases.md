# Purchasing external SEO data · Einkauf externer SEO-Daten

> Update, December 2026: a separate operator profile is optional. The account stored in the operator settings applies to every workspace of the installation. See [providers](../providers.md). · Ein eigenes Betreiberprofil ist optional. Das in den Betreiber-Einstellungen hinterlegte Konto gilt für alle Workspaces der Installation.

> Update, December 2026: SE Ranking stands beside DataForSEO for some kinds of data, with an account of its own and a different receipt. See [two suppliers](0022-data-suppliers.md). · SE Ranking steht für einige Datenarten neben DataForSEO, mit eigenem Konto und anderem Beleg. Siehe [zwei Anbieter](0022-data-suppliers.md).

## English

**Decision.** DataForSEO supplies paid external SEO data. The [operator profile](../public/market-supplier.md) selects the account, permitted workspace, customer, retention grant, modules and budget. This integration is available for self-hosting. Cloud and Connect require their own operator credentials and grants. Imports, first-party measurements and local suggestions stay independent.

1. **Selection.** Check existing results and pending work in the authorized workspace. Preserve the actual scope of the source. Domain and competition share a snapshot. Purchased global backlinks can be reused across markets. A scheduled run needs a fresh measurement.
2. **Quote.** The [product catalogue](../../packages/core/src/providers/dataforseo-products.ts) owns the endpoint, tariff and receipt identity. The [pricing module](../../packages/core/src/pricing.ts) calculates exact amounts. Keep the approved provider estimate, EUR budget and platform wallet separate. A quote creates no charge.
3. **Dispatch.** Confirmation binds the original selection, identity and price. PostgreSQL checks rights, locks the budget and records the job atomically. A worker lease lets the [account client](../../packages/core/src/providers/dataforseo-client.ts) check the tariff and balance. Only the current worker can record the first dispatch. The paid transport accepts a single request to the selected product.
4. **Delivery.** Domain, backlink and keyword adapters verify the response and map it into their respective contracts. An invoice can exist without usable data. A partial measurement proves only the positions observed.
5. **Recovery.** After a possible dispatch, the worker can query the original receipt or an accepted result. A restore can authorize accounting for the original customer without granting permission to send or publish old work. An unknown charge keeps its commitment. See [keyword orders](0002-keyword-orders.md) and [the ledger](0004-eur-ledger.md).

The installer, API and worker share [market terms](../../packages/core/src/market-plan.ts) and contract schemas. The installer can validate an operator profile without importing a database driver. Keep database access in the order services. The [wire format](../../packages/core/src/providers/dataforseo-protocol.ts) preserves the original decimal tokens and rejects duplicate fields. The [budget calculation](../../packages/database/migrations/dataforseo_budget.sql) retains the full amount for unresolved purchases, even if an expired worker supplies a cheaper invoice. Only a verified receipt can reduce that commitment.

Keep product-specific validation close to its adapter. New purchase types must define the priced unit, scope for reuse, dispatch proof and recovery test before activation.

## Deutsch

**Entscheidung.** DataForSEO liefert kostenpflichtige externe SEO-Daten. Das [Betreiberprofil](../public/market-supplier.md) legt Konto, Workspace, Kunde, Speicherfreigabe, Module und Budget fest. Die direkte Anbindung ist für den Eigenbetrieb verfügbar. Cloud und Connect benötigen eigene Betreiberkonten und Freigaben. Importe, eigene Messungen und lokale Vorschläge bleiben unabhängig.

1. **Auswahl.** Prüfe zuerst gespeicherte Ergebnisse und offene Aufträge im berechtigten Workspace. Maßgeblich ist der Geltungsbereich der Quelle. Domain und Wettbewerb teilen einen Datenstand. Weltweite Linkdaten aus dem Einkauf lassen sich marktübergreifend verwenden. Ein geplanter Messtermin braucht eine frische Messung.
2. **Angebot.** Der [Produktkatalog](../../packages/core/src/providers/dataforseo-products.ts) ordnet Endpunkt, Tarif und Belegmerkmale einander zu. Die [Preisberechnung](../../packages/core/src/pricing.ts) rechnet mit exakten Beträgen. Der bestätigte Anbieterpreis, das Eurobudget und das Plattformguthaben bleiben getrennt. Das Angebot löst keine Buchung aus.
3. **Versand.** Die Bestätigung bindet Auswahl, Identität und Preis. PostgreSQL prüft Rechte, reserviert das Budget und speichert den Auftrag in einer Transaktion. Der zuständige Worker darf über den [Kontozugriff](../../packages/core/src/providers/dataforseo-client.ts) Tarif und Guthaben prüfen. Nur der aktuell berechtigte Worker kann den Erstversand vermerken. Die Freigabe erlaubt genau eine kostenpflichtige Anfrage an das ausgewählte Produkt.
4. **Lieferung.** Die Adapter für Domains, Backlinks und Keywords prüfen die Antwort und überführen sie in das jeweilige Datenformat. Eine Rechnung kann auch ohne verwertbare Daten vorliegen. Eine Teilmessung belegt nur die beobachteten Positionen.
5. **Wiederherstellung.** Nach einem möglichen Versand darf der Worker den ursprünglichen Beleg oder ein angenommenes Ergebnis abfragen. Nach Wiederherstellung ist die Abrechnung für den ursprünglichen Kunden möglich. Alte Aufträge erhalten dadurch keine erneute Versand- oder Veröffentlichungsfreigabe. Unklare Kosten bleiben im Budget gebunden. Siehe [Keyword-Aufträge](0002-keyword-orders.md) und [Guthaben](0004-eur-ledger.md).

Installation, API und Worker verwenden die gleichen [Regeln für Marktangebote](../../packages/core/src/market-plan.ts) und Datenschemata. So kann die Installation das Betreiberprofil ohne Datenbanktreiber prüfen. Die Auftragsdienste kapseln den Datenbankzugriff. Beim [Einlesen der Antwort](../../packages/core/src/providers/dataforseo-protocol.ts) bleiben Dezimalbeträge exakt erhalten. Doppelte Felder führen zur Ablehnung. Die [Budgetberechnung](../../packages/database/migrations/dataforseo_budget.sql) hält bei ungeklärten Käufen den vollen Betrag zurück. Meldet ein abgelöster Worker einen geringeren Betrag, gibt erst der bestätigte Beleg die Differenz frei.

Die fachliche Prüfung gehört zum jeweiligen Adapter. Lege vor der Freischaltung einer neuen Abrufart die Preiseinheit, die Grenzen der Wiederverwendung, den Versandnachweis und den Wiederherstellungstest fest.
