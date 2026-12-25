# Archive and deletion · Archiv und Löschung

Status · Accepted · Angenommen

## English

### Decision

One table, `app.closure`, says what is archived, in the trash, being erased or erased. Websites, clients, organizations and accounts share it. No other table gets a deletion flag. Access functions read it, so a closed target is closed for every page, key, agent and job at once.

`app.erasure_rule` names every table once and says what a deletion does with it: erase, keep with redacted columns, cascade or leave alone because it is shared. A test fails when a table has no rule. **Whoever adds a table adds its rule in the same migration.**

The worker erases in small steps, each in its own transaction with stored progress. An interruption costs one step. The order follows the rules, never the order of foreign keys found at runtime.

Accounting stays: postings, invoices and supplier receipts keep amounts and identifiers but lose domains, names and contents. Rows of websites, organizations and users remain as empty shells so these references hold.

The final deletion waits for purchased balance, refunds, disputes and unfinished invoices. Only the operator may release a remaining balance, for exactly the amount shown.

Every erased target leaves a digest. After a restored backup these receipts erase again before anybody gets access. Decisions from before the restore never erase anything on their own.

The final deletion starts switched off. `app.erasure_open()` answers no, so nobody and no schedule erases anything, and no page names a date. The only exception is a deletion that had already begun and that a receipt repeats after a restored backup. Switching it on is a migration that replaces this function and gives everything in the trash 30 new days.

### Rejected

- **A flag on each table.** Every query would have to remember it.
- **Deleting at once with foreign key cascades.** It locks for long, cannot be undone and would remove receipts.
- **Waiting periods by plan or role.** Thirty days for everybody are easier to explain.

## Deutsch

### Entscheidung

Eine einzige Tabelle, `app.closure`, sagt, was archiviert ist, im Papierkorb liegt, gerade gelöscht wird oder gelöscht ist. Websites, Kunden, Organisationen und Konten teilen sie sich. Keine andere Tabelle bekommt ein Löschkennzeichen. Die Zugriffsfunktionen lesen sie, deshalb ist ein geschlossenes Ziel für jede Seite, jeden Schlüssel, jeden Agenten und jeden Auftrag sofort zu.

`app.erasure_rule` nennt jede Tabelle einmal und sagt, was eine Löschung mit ihr macht: löschen, mit geleerten Spalten behalten, mitlöschen lassen oder als gemeinsame Daten stehen lassen. Ein Test schlägt fehl, wenn einer Tabelle die Regel fehlt. **Wer eine Tabelle anlegt, trägt ihre Regel in derselben Migration ein.**

Der Worker löscht in kleinen Schritten, jeder in eigener Transaktion mit gespeichertem Stand. Ein Abbruch kostet einen Schritt. Die Reihenfolge folgt den Regeln und nie den Fremdschlüsseln, die zur Laufzeit gefunden werden.

Die Buchhaltung bleibt: Buchungen, Rechnungen und Lieferantenbelege behalten Beträge und Kennungen, verlieren aber Domains, Namen und Inhalte. Websites, Organisationen und Nutzer bleiben als leere Hüllen, damit diese Verweise halten.

Die endgültige Löschung wartet auf gekauftes Guthaben, Erstattungen, Streitfälle und unfertige Rechnungen. Nur der Betreiber gibt restliches Guthaben frei, und nur über genau den angezeigten Betrag.

Jedes gelöschte Ziel hinterlässt einen Prüfwert. Nach einer wiederhergestellten Sicherung löschen diese Belege erneut, bevor jemand Zugriff bekommt. Entscheidungen von vor der Wiederherstellung löschen von allein nichts.

Das endgültige Löschen ist zu Beginn ausgeschaltet. `app.erasure_open()` antwortet mit Nein, deshalb löscht niemand und kein Zeitplan etwas endgültig, und keine Seite nennt ein Datum. Die einzige Ausnahme ist eine schon begonnene Löschung, die ein Beleg nach einer wiederhergestellten Sicherung wiederholt. Eingeschaltet wird es mit einer Migration, die diese Funktion ersetzt und allem im Papierkorb 30 neue Tage gibt.

### Verworfen

- **Ein Kennzeichen in jeder Tabelle.** Jede Abfrage müsste daran denken.
- **Sofort löschen über Fremdschlüssel.** Das sperrt lange, lässt sich nicht zurücknehmen und würde Belege entfernen.
- **Fristen je Tarif oder Rolle.** Dreißig Tage für alle sind leichter zu erklären.
