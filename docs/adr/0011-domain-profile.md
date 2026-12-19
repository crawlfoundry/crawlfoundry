# Domain profile · Domain-Profil

Status: Accepted

## English

### Context

Market fetches of a domain were separate documents per website. Two websites of one customer bought the same backlinks twice, a refresh on the same day bought again, and each screen read its own copy. Monthly histories were bought in full every month although only the newest month was new. Agencies want one current picture per domain that grows with every fetch without losing older states.

### Decision

1. **One profile per customer.** A domain profile belongs to the organization and the customer. All websites of the customer read and feed it. Other customers and organizations never see it. Readers are `SECURITY DEFINER` functions behind `data.domain_visible`, writers run inside the purchase transaction.
2. **Immutable observations.** Every saved fetch becomes a dated observation with module, market, day, source, rows, total, partial flag and simulated flag. Nothing is overwritten. Newest figures, time series and merged lists are derived from the observations. An entry is lost only when a complete list no longer contains it or the provider names a loss date.
3. **Freshness per module.** Market modules of the own domain stay fresh for 14 days, of other domains for 30 days, link modules for 7 days, daily link series for the day and monthly histories for the month. A fresh copy from any website of the customer answers a request without a purchase.
4. **Lock for the same day.** A refresh returns a copy bought on the same day. `jobs.offer_market`, `jobs.accept_market` and `jobs.next_market_series` check pending orders and same-day copies across all websites of the customer under the customer row lock of `billing.lock_parents`. A conflicting purchase answers `conflict` or is skipped, it never charges twice.
5. **Missing months only.** A stale monthly history (`history`, `linkHistory`) buys only the months after the newest stored month. The read model composes the series from the observations, the newest observation of a month wins, at most 120 months. The preview names the reduced rows and price before consent. A gap before the stored range buys the full window again.

### Consequences

- Migrations `domain_profile.sql`, `domain_work.sql` and `domain_months.sql` add the tables, the readers, the composed histories and the customer-wide checks additively.
- A short history document is complete for every reader through `data.domain_documents`, because the series is composed there.
- Retention keeps figures and observations for 36 months and raw documents as described in [Domain profile](../domain-profile.md).

## Deutsch

### Kontext

Marktabrufe einer Domain waren getrennte Dokumente je Website. Zwei Websites eines Kunden kauften dieselben Backlinks doppelt, eine Aktualisierung am selben Tag kaufte erneut, und jede Ansicht las ihre eigene Kopie. Monatsverläufe wurden jeden Monat vollständig gekauft, obwohl nur der neueste Monat neu war. Agenturen wollen je Domain ein aktuelles Bild, das mit jedem Abruf wächst, ohne ältere Stände zu verlieren.

### Entscheidung

1. **Ein Profil je Kunde.** Ein Domain-Profil gehört der Organisation und dem Kunden. Alle Websites des Kunden lesen und füllen es. Andere Kunden und Organisationen sehen es nie. Leser sind `SECURITY DEFINER`-Funktionen hinter `data.domain_visible`, Schreiber laufen in der Kauftransaktion.
2. **Unveränderliche Beobachtungen.** Jeder gespeicherte Abruf wird eine datierte Beobachtung mit Modul, Markt, Tag, Quelle, Zeilen, Gesamtzahl, Teilmarke und Simulationsmarke. Nichts wird überschrieben. Neueste Werte, Zeitreihen und zusammengeführte Listen entstehen aus den Beobachtungen. Ein Eintrag gilt erst als verloren, wenn eine vollständige Liste ihn nicht mehr enthält oder der Anbieter ein Verlustdatum nennt.
3. **Frische je Modul.** Marktmodule der eigenen Domain bleiben 14 Tage frisch, anderer Domains 30 Tage, Linkmodule 7 Tage, tägliche Linkreihen den Tag und Monatsverläufe den Monat. Eine frische Kopie von irgendeiner Website des Kunden beantwortet eine Anfrage ohne Kauf.
4. **Sperre für denselben Tag.** Eine Aktualisierung liefert eine am selben Tag gekaufte Kopie. `jobs.offer_market`, `jobs.accept_market` und `jobs.next_market_series` prüfen offene Aufträge und Kopien desselben Tages über alle Websites des Kunden unter der Kundensperre von `billing.lock_parents`. Ein widersprechender Kauf antwortet mit `conflict` oder entfällt, er belastet nie doppelt.
5. **Nur fehlende Monate.** Ein veralteter Monatsverlauf (`history`, `linkHistory`) kauft nur die Monate nach dem neuesten gespeicherten Monat. Das Lesemodell setzt die Reihe aus den Beobachtungen zusammen, die neueste Beobachtung eines Monats gewinnt, höchstens 120 Monate. Die Vorschau nennt die verringerten Zeilen und den Preis vor der Zustimmung. Eine Lücke vor dem gespeicherten Bereich kauft das ganze Fenster neu.

### Folgen

- Die Migrationen `domain_profile.sql`, `domain_work.sql` und `domain_months.sql` ergänzen Tabellen, Leser, zusammengesetzte Verläufe und die kundenweiten Prüfungen additiv.
- Ein kurzes Verlaufsdokument ist für jeden Leser über `data.domain_documents` vollständig, weil die Reihe dort zusammengesetzt wird.
- Die Aufbewahrung hält Werte und Beobachtungen 36 Monate und Rohdokumente wie in [Domain-Profil](../de/domain-profil.md) beschrieben.
