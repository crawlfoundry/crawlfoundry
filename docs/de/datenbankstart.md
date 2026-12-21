# Erstinstallation und Aktualisierung der Datenbank

[English](../database-bootstrap.md)

Verwende die reguläre [Installation](betrieb.md). Die vollständige Migrationsliste und alle SQL-Dateien bleiben im Paket. Bei leerer Datenbank prüft der [Runner](../../packages/database/src/migrate.ts) die Namen, Reihenfolge und SHA-256-Prüfsummen der ersten 327 Schritte sowie das [generierte Schema](../../packages/database/migrations/compact/327.sql). Er legt die endgültigen Objekte an und vermerkt alle ursprünglichen Prüfsummen einzeln. Installationskennung, Zugriffsregeln und Zeitpunkt des ersten Preises entstehen vor Ort. Die festgelegte Version von pg-boss erstellt ihr Schema und die Warteschlangen selbst. Das generierte SQL setzt deren Anwendungsrechte.

Anwendungsschema, Startdaten, Historie und folgende Migrationen teilen sich eine Transaktion. Nach einem Abbruch können das Warteschlangenschema und die leere Migrationstabelle erhalten bleiben. Behebe die Ursache und wiederhole die Installation mit derselben geprüften Version. Bei einer Abweichung der Prüfsummen brich ab und vergleiche das Paket mit der signierten Veröffentlichung. Bewahre die Installation und ihre Sicherung auf. Ändere keine Prüfsummen und führe das generierte SQL nie von Hand aus.

Bei vorhandener Historie spielt der Runner die ausstehenden Migrationen ein. Eine Wiederherstellung behält die Quarantäne und den Wechsel der Installationskennung bei. Ergänze für Änderungen nach Schritt 327 eine neue Migration in [history.ts](../../packages/database/src/history.ts) gemäß [Mitwirken](mitwirken.md). Das kompakte Schema bleibt unverändert.

Der gebündelte Operator prüft die vollständige Reihenfolge und die Prüfsummen aller Migrationen einschließlich der Schritte nach 327. Fehlende, veränderte oder zusätzliche Dateien im Migrationsverzeichnis führen zum Abbruch. Bei leerer Historie prüft er zudem Eigentümer und Rechte der Migrationstabelle. Fremde Schemata, ausstehende Aufträge und unbekannte Warteschlangen verhindern die Neuinstallation. Bewahre die betroffene Datenbank zur Prüfung auf. Verwende für eine Neuinstallation eine separate leere Datenbank.

## Vergleich wiederholen

Führe die Befehle mit der festgelegten Node-Version und den Projektabhängigkeiten im Stammverzeichnis aus. Sie erstellen temporäre lokale PostgreSQL-18-Cluster.

```sh
node tools/generate-compact.ts
node --test --test-concurrency=1 tests/db/migration-catalog-install.test.ts tests/db/restore.test.ts tests/fast/release.test.ts
node --test --test-concurrency=1 tests/db/packaged-operator.test.ts tests/fast/archive.test.ts tests/fast/backup-streams.test.ts
node tools/measure-install-template.ts --tables
```

Der erste Befehl erzeugt das Schema aus der historischen Kette im Speicher und vergleicht es mit der gespeicherten Datei. Die Tests vergleichen Eigentümer, Rechte, Zeilenregeln, Trigger, weitere Katalogobjekte und alle Startdaten einschließlich Sequenzen bei Stand 327 und nach den Folgeversionen. Sie prüfen installationsabhängige Kennungen und Zeitpunkte separat. Der letzte Befehl vergleicht zusätzlich vier Anmelderollen in unabhängigen Clustern. Das dabei erzeugte Archiv dient nur diesem lokalen Test.

Der Operatortest baut das Kommando aus dem Servercode und verwendet die für Docker vorbereiteten Migrationsdateien. Er leitet Port und Datenbanknamen auf einen temporären lokalen Cluster um. Er prüft Paketmanipulationen, Sicherungsmetadaten und die Quarantäne einer PostgreSQL-Kopie. Archiv und Datenströme haben eigene Tests. Die vollständige Wiederherstellung aus einem Datenbankexport in Docker erfordert noch einen eigenen Probelauf.

Die Messung nennt alle für den Datenvergleich geprüften Objekte, einschließlich leerer Tabellen aus handgeschriebenem SQL. Sie gibt die Datenbankgröße in Bytes und die Laufzeiten für eine kompakte Installation und eine zweistufige historische Installation aus (erste Migration und anschließendes Upgrade). Die Werte hängen vom Rechner ab und schließen die Einrichtung der Warteschlangen ein.

Nur bei Änderungen am Generator benötigen Maintainer `node tools/generate-compact.ts --write`. Prüfe den erzeugten Unterschied und die Prüfsumme in [compact.ts](../../packages/database/src/compact.ts) zusammen. Das Schema enthält die endgültigen Definitionen einschließlich dynamischer Änderungen. Ein Verweis mit `@body` bezeichnet einen unveränderten Funktionskörper durch Migrationsnummer ab eins, Startposition ab null und Länge in UTF-16-Codeeinheiten nach Umstellung auf LF. So bleiben die Originaldateien die Quelle dieser Funktionskörper. Der Runner löst die Verweise erst nach der Prüfung aller 327 Schritte und des Schemas auf.
