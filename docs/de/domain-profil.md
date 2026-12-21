# Domain-Profil

[English](../domain-profile.md)

Jedes Domain-Profil gehört zu einer Organisation und einem Kunden. Im Eigenbetrieb können berechtigte Personen die Messungen ihrer Website in der App einsehen. Für kostenlose Importe und nachweisliche Beispieldaten gelten die üblichen Website-Rechte.

Damit eine weitere Website desselben Kunden eingekaufte Daten verwenden darf, braucht sie eine gültige Anbieterfreigabe. Die Prüfung umfasst gespeicherte Kopien, Monatswerte und zusammengeführte Listen. Gemischte Listen berücksichtigen nur erlaubte Beobachtungen. Für externe API- und MCP-Zugriffe gilt die Freigabe je Lesezugang. Berichte und eingebaute Exporte benötigen eine eigene Freigabe für den Empfänger. Ein öffentlicher Link weist keinen berechtigten Empfänger nach. Der ursprüngliche Kaufbeleg bleibt für berechtigte Betreiber einsehbar.

## Was ein Abruf behält

Jeder gespeicherte Abruf bleibt eine datierte Beobachtung: Modul, Markt, Tag, Quelle, Zeilenzahl, Gesamtzahl, Teildaten-Kennzeichen und für Personen, die die Website verwalten, der abgerechnete Betrag. Nichts wird überschrieben. Suchmodule gelten je Markt, Linkmodule stammen aus dem weltweiten Index.

Aus den Beobachtungen leitet das Profil drei Sichten ab:

- **Neueste Werte.** Jede Kennzahl zeigt ihren neuesten Wert mit dem Messtag und der Website, die ihn abgerufen hat.
- **Verläufe.** Ein Wert je Tag und Kennzahl. Monatsverläufe liefern einen Wert je Monat, tägliche Linkreihen einen je Tag.
- **Zusammengeführte Listen.** Keywords, Seiten, organische Wettbewerber, Keyword-Lücken, Ankertexte, verweisende Domains, verlinkte Seiten und Links erscheinen je einmal mit erster und letzter Sichtung. **Verloren** ist ein Eintrag nur, wenn eine vollständige Liste ihn nicht mehr enthält oder der Anbieter ein Verlustdatum nennt. Fehlt er nur in einer Teilliste, steht er **nicht im letzten Auszug**.

## Frische und Wiederverwendung

Ein Modul wird erst wieder gekauft, wenn seine gespeicherte Kopie zu alt ist:

| Modul                          | Frisch für      |
| ------------------------------ | --------------- |
| Marktmodule der eigenen Domain | 14 Tage         |
| Marktmodule anderer Domains    | 30 Tage         |
| Linkmodule                     | 7 Tage          |
| Tägliche Linkreihen            | denselben Tag   |
| Monatsverläufe                 | denselben Monat |

Eine aktuelle, freigegebene Kopie beantwortet die Anfrage ohne neuen Kauf. Bei einer Aktualisierung auf derselben Website am selben Tag erscheint die an diesem Tag gekaufte Kopie.

Ein veralteter Monatsverlauf kauft nur die Monate nach dem neuesten gespeicherten Monat. Die Vorschau zeigt die kleinere Zahl an Monaten und den Preis vor der Zustimmung. Der Verlauf liest danach alle gespeicherten Monate zusammen, der neueste Abruf eines Monats gewinnt. Zwei Websites eines Kunden kaufen dasselbe Modul nie gleichzeitig: Solange ein Auftrag offen ist oder eine Kopie vom selben Tag besteht, wird ein zweiter Kauf abgelehnt oder übersprungen und kostet nichts.

## Organische Wettbewerber

Organische Wettbewerber der eigenen Domain werden Vorschläge im Wettbewerber-Pool jeder Website des Kunden mit dieser Domain. Ein ausgeblendeter Host bleibt ausgeblendet. **Organische Wettbewerber** kann auch nur die Domains des Pools abfragen, höchstens zehn. Ein solcher gefilterter Abruf ist ein eigenes Modul und zählt nie als vollständige Liste.

## Wo das Profil erscheint

- **Backlinks** liest die Linkmodule des Profils. **Frühere Prüfungen** sind Stände des Profils, einer je Domain und Tag.
- **Wettbewerbsanalyse** liest je Domain das neueste Modul aus dem Profil.
- **Keyword-Datenbank** füllt leeres Suchvolumen, Schwierigkeit, Suchintention und Elemente der Suchseite mit ihrem Tag aus dem Profil. Gemessene Werte gehen immer vor.
- **Dashboard** zeigt eine Kachel **Domain-Profil** mit den neuesten Werten der eigenen Domain und ihrem Stand.
- **Action Center** schlägt Arbeit aus dem Profil vor: Keywords auf Position 4 bis 10 und auf Seite 2, Top-10-Treffer, die Elemente der Suchseite nach unten drücken (gefährdeter Traffic), Treffer mit schwächerer Linkstärke als die Suchseite im Schnitt, defekte Linkziele und verweisende Domains mit einem Spam-Wert ab 60.

## Modulzustände und eigene Abrufe

Jedes Modul einer Domain hat genau einen Zustand: **bereit** (eine gespeicherte Kopie, auch eine Teilkopie), **läuft** (ein angenommener Auftrag innerhalb seiner Frist plus einer Worker-Lease), **fehlgeschlagen** mit Grund oder **fehlt** mit Preis. Ein offener Auftrag nach seiner Frist endet als **stalled**, ein unbestätigter Beleg als **unconfirmed**, nichts wartet endlos. Ablehnungen der Kontoprüfung des Anbieters heißen **balance**, **rates**, **tariff**, **account** und **busy**. Kontoprüfungen laufen höchstens fünfmal je Minute und werden nach einer Ratenbegrenzung wiederholt.

Eine Fläche (**Domain-Übersicht**, **Backlinks**, **Wettbewerbsanalyse**, **Keyword-Recherche**) zeigt ihre volle Ansicht erst nach ihrem eigenen Abruf der Domain. Teile, die andere Flächen ins Profil gebracht haben, bleiben ein Hinweis in der Startansicht und machen den ersten Abruf günstiger. Die Keyword-Lücke vergleicht mit dem bestätigten Wettbewerber-Pool, sonst mit den selbst gewählten Domains, sonst sagt sie, dass keine gewählt ist.

Listen blättern auf dem Server, standardmäßig 20 Zeilen, sortierbar nach den Zahlen ihrer Art und durchsuchbar im Schlüssel. Verläufe liefern die feinste Reihe im Zeitraum (Tag, Monat oder Abruf). Ein Zeitraum kürzer als jede Reihe liefert die letzten zwei Werte und sagt das.

## Aufbewahrung

Kennzahlen und Beobachtungen bleiben 36 Monate. Rohdokumente bleiben die zehn neuesten je Modul und alles, was jünger als sechs Monate ist. Ältere Rohdokumente entfallen. Ihre Beobachtung, Kennzahlen und Listeneinträge bleiben. Ein Dokument, das noch Arbeit im Action Center belegt, bleibt ebenfalls.
