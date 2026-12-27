# Website handover · Website-Übergabe

Status · Accepted · Angenommen

## English

Many private records refer to a workspace directly. Reassigning it would expose old work or require deleting records that the previous organization needs. In one transaction we create an offline workspace under the chosen client, copy the approved fields and archive the previous workspace after stopping its access and schedules. The destination gets a new ID. Financial receipts remain under their original keys.

The invitation stores a digest. Claiming it removes that digest and binds the recipient, client and owner permissions. The sending owner confirms the exact identity and scope. The client is never shown to that side. The existing mail queue holds the encrypted message until delivery or final failure. After the confirmation it also tells the new owner that the website has arrived.

The code has 16 characters without look-alikes, which is 80 bits of chance. People can read it out and type it. A new code ends the previous one, and entries are limited per person.

Audits of uploaded pages are copied under new IDs with a receipt in `data.transferred_audit`, which keeps the access rules of received audits. Their jobs stay behind, so `data.audit.operation_id` is empty for these copies only. Crawled audits stay in the archive because their size, logs and costs belong to the previous organization.

## Deutsch

Viele private Daten gehören direkt zur Website. Ein Wechsel der Organisation an diesem Datensatz könnte alte Arbeiten offenlegen oder ihre Löschung erfordern. In einer Transaktion legen wir beim gewählten Kunden eine Website ohne aktive Verbindungen an, übernehmen die freigegebenen Angaben, beenden Zugriffe und Zeitpläne und archivieren die bisherige Website. Das Ziel erhält eine neue Kennung. Abrechnungen behalten ihre bisherigen Zuordnungen.

Die Einladung speichert einen Prüfwert. Bei der Annahme entfällt er und die Übergabe wird an Empfänger, Kunden und Inhaberrechte gebunden. Der abgebende Inhaber bestätigt genau diese Person und den Umfang. Den gewählten Kunden sieht diese Seite nie. Der Mailversand hält die Nachricht bis zur Zustellung oder zum endgültigen Fehlschlag verschlüsselt vor. Nach der Bestätigung sagt er auch dem neuen Inhaber, dass die Website da ist.

Der Code hat 16 Zeichen ohne verwechselbare Zeichen, das sind 80 Bit Zufall. Er lässt sich vorlesen und abtippen. Ein neuer Code beendet den alten, und die Eingaben sind je Person begrenzt.

Prüfungen hochgeladener Seiten werden unter neuen Kennungen kopiert und erhalten einen Beleg in `data.transferred_audit`. Damit gelten weiter die Regeln für übernommene Prüfungen. Ihre Aufträge bleiben zurück, deshalb ist `data.audit.operation_id` nur bei diesen Kopien leer. Prüfungen aus eigenen Abrufen bleiben im Archiv, weil Umfang, Protokolle und Kosten zur bisherigen Organisation gehören.
