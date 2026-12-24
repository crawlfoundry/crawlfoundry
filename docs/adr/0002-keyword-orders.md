# Keyword measurements and the shared wallet

> Update, December 2026: the operator can also store the account of the installation in the admin area. It then applies to every workspace. See [providers](../providers.md). · Der Betreiber kann das Konto der Installation auch im Admin-Bereich hinterlegen. Es gilt dann für alle Workspaces.

## English

An audit owns a crawl target, page limits and evidence. A keyword order owns a confirmed set of measurement units. The two use separate queues and histories while sharing the payer, holds on common limits, lock order and idempotency registry. The confirmed quote binds identity, site, customer, feature grants, rate version, expiry and a maximum total. Identical keyword metrics share one supplier task across devices. A ranking requires a new measurement on the specified device.

The worker commits a dispatch intent before I/O. It can recover a receipt by tag or poll accepted tickets. A lost acknowledgement never causes a second purchase. An unresolved hold expires after 24 hours. An accepted ranking check that the supplier still reports as unfinished counts as missing after one hour if other results of the order arrived, otherwise after three. The supplier aims for 45 minutes. A failed read never ends a check. An older worker can record a verifiable late invoice for review without charging the customer. Status lists at most ten orders needing review by reference. Private phrases and provider credentials stay out of these diagnostics.

The database verifies the evidence against the dispatched tags and counts distinct complete units actually published. Incomplete values remain marked by partial order status. Capture and release occur in the same transaction. The cost of the supplier and the confirmed customer charge remain separate. The only live keyword account is an explicitly enabled [DataForSEO profile](../public/market-supplier.md) in self-hosted mode. Its daily budget covers domain, backlink and keyword orders across UTC day boundaries while a charge is unresolved. The worker binds dispatch and recovery to the same account and grant. Without that profile there is no live transport.

Run `node --test tests/contracts/keyword-orders.test.ts tests/contracts/keyword-work.test.ts tests/db/keyword-recovery.test.ts` with the repository's pinned Node version.

## Deutsch

Ein Audit braucht ein Prüfziel, Seitenlimits und Belege. Ein Keyword-Auftrag umfasst bestätigte Messeinheiten. Beide haben eigene Warteschlangen und Verläufe. Sie teilen sich Zahler, gemeinsame Limits, Sperrfolge und Wiederholungsschutz. Das Angebot bindet Identität, Website, Kunde, Zugriffsrechte, Preisversion, Ablauf und Höchstbetrag. Identische Kennzahlen werden für mehrere Geräte gemeinsam abgerufen. Ein Ranking erfordert eine neue Messung für das gewählte Gerät.

Der Worker speichert den geplanten Versand vor dem Abruf. Er kann Belege über die Versandkennung abgleichen oder den Stand angenommener Aufgaben prüfen. Eine verlorene Bestätigung löst keinen zweiten Kauf aus. Nach 24 Stunden wird eine ungeklärte Reservierung freigegeben. Eine angenommene Ranking-Abfrage, die der Anbieter weiter als offen meldet, gilt nach einer Stunde als fehlend, wenn andere Ergebnisse des Auftrags da sind, sonst nach drei. Der Anbieter nennt 45 Minuten als Ziel. Ein fehlgeschlagener Abruf beendet keine Abfrage. Ein verspäteter Kostenbeleg bleibt zur Prüfung erhalten, ohne das Konto nachträglich zu belasten. Der Betreiberstatus listet bis zu zehn zu prüfende Aufträge anhand ihrer Kennung auf. Private Suchbegriffe und Zugangsdaten bleiben geschützt.

Die Datenbank vergleicht die Nachweise mit den Versandkennungen und zählt jede vollständig gelieferte Messeinheit einmal. Bei unvollständigen Werten zeigt der Auftrag eine Teillieferung. Belastung und Freigabe erfolgen in derselben Transaktion. Einkauf und bestätigter Kundenpreis bleiben getrennt. Für echte Keyword-Käufe ist im Eigenbetrieb ein ausdrücklich aktiviertes [DataForSEO-Profil](../public/market-supplier.md) nötig. Domain-, Link- und Keyword-Aufträge teilen sich das Tagesbudget. Offene Kosten bleiben über die UTC-Tagesgrenze hinaus berücksichtigt. Der Worker bindet Versand und Belegabgleich an dasselbe Konto und dieselbe Freigabe. Ohne Profil gibt es keinen echten Versand.

Die Prüfung läuft mit der festgelegten Node-Version über `node --test tests/contracts/keyword-orders.test.ts tests/contracts/keyword-work.test.ts tests/db/keyword-recovery.test.ts`.
