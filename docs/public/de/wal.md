# Unter Linux bis zu einem Datenbankstand wiederherstellen

Dieses optionale Verfahren ergänzt [geprüfte verschlüsselte Sicherungen](installation.md#sichern-und-aktualisieren). Du brauchst den passenden Controller, Docker auf einem lokalen Linux-amd64-Rechner und das mitgelieferte PostgreSQL-Image. Die Sicherung erfasst die Installation und bei eingerichtetem internem Tracking auch dessen Datenbank.

## Speicher vorbereiten

Die physische Basiskopie, das Transaktionsprotokoll (WAL) und die Webdateien liegen im Dateisystem im Klartext. Verwende ein separat geschütztes, verschlüsseltes Laufwerk außerhalb der Installation. Prüfe vor dem Start, ob es eingebunden ist und genug Platz hat. Der Controller prüft Eigentümer und Zugriffsrechte. Verschlüsselung, Replikation und Speicherort musst du separat prüfen. Halte eine zweite Kopie auf einem unabhängigen System und den vorhandenen privaten Wiederherstellungsschlüssel getrennt davon. Verwende einen neuen Pfad unter einem vorhandenen Verzeichnis des Betreibers mit Modus 0700. Das Dateisystem muss Linux-Rechte und die dauerhafte Synchronisierung von Dateien und Verzeichnissen unterstützen.

Ersetze die Beispielpfade und führe die Befehle als Betreiber aus. Der erste Aufruf erstellt eine Basiskopie und liefert einen ersten Sicherungspunkt. Halte Namen und Zeiten außerhalb des Rechners fest.

```sh
home="$HOME/crawl/instance"
vault=/srv/crawl-encrypted/series-01
key=/srv/recovery/instance.key
node dist/cf.mjs wal-start --home "$home" --vault "$vault" --key "$key" --confirm
node dist/cf.mjs wal-point --home "$home" --vault "$vault" --key "$key"
node dist/cf.mjs wal-status --home "$home" --vault "$vault" --key "$key"
```

Der Empfänger speichert die Änderungen fortlaufend. Plane wiederkehrende Aufrufe von `wal-point` ein. Überwache verpasste Aufrufe, Rückgabecodes ungleich null und freien Speicher. Plane für ein Ziel von fünf Minuten zwischen geprüften Sicherungspunkten Zeit für Archivierung und Übertragung ein. Beginne für die Messung etwa mit einem Aufruf pro Minute. `wal-point` prüft das jüngste Intervall vor dem nächsten Punkt. `wal-status` prüft zusätzlich sämtliche früheren WAL-Intervalle und endet mit Code 2, wenn der letzte Punkt in der Zukunft liegt oder älter als fünf Minuten ist. Teste den jüngsten Punkt auf dem unabhängigen Speicher. Der lokale Status belegt nur den lokalen Stand.

Jeder Punkt schließt ein Segment mit 16 MiB ab. Die Speicherung erfolgt komprimiert. Zwischen zwei Punkten sind höchstens 2.048 aufeinanderfolgende Segmente möglich. Plane Platz für eine weitere Datenbankkopie zum Prüfen ein. Beginne bei Updates, Profilwechseln und nach einer Unterbrechung eine neue Serie. Bewahre zusammengehörige Segmente vollständig auf. Beende den Empfänger vor dem Stoppen der Quelle.

```sh
node dist/cf.mjs wal-stop --home "$home" --vault "$vault" --key "$key" --confirm
```

Ein aktiver Empfänger sperrt manuelle und automatische Updates. Die Installation vermerkt den Empfänger vor der ersten Datenbankkopie. Mit dem ursprünglichen Verzeichnispfad kannst du ihn auch dann stoppen, wenn diese Kopie abbricht oder der externe Speicher ausfällt. Auch ein vollständiger Stopp der Installation beendet den Empfang. Beginne nach dem Neustart der Quelle eine neue Serie.

## Ohne den ursprünglichen Rechner exportieren

Halte Controller und Image der ursprünglichen Version offline bereit. Setze `point` auf den extern festgehaltenen Namen und `archive` auf eine neue Datei außerhalb des Sicherungs- und Schlüsselverzeichnisses. Der Controller prüft Basiskopie, Webdateien und Protokoll. Er stellt eine isolierte Kopie ohne Netzwerk bis zum gewählten Punkt wieder her und prüft das verschlüsselte Archiv, bevor er es bereitstellt. Vorhandene Dateien bleiben erhalten.

```sh
node dist/cf.mjs wal-export --vault "$vault" --key "$key" --point "$point" --archive "$archive"
```

Für die Arbeitskopie braucht Docker Platz für die komplette Datenbank. Das Sicherungslaufwerk muss beim Export beschreibbar sein und zusätzlich Platz für die entschlüsselte Archivprüfung bieten. Wenn der Rechner während der Wiedergabe ausfällt, wiederhole den Export mit demselben Pfad. Der Controller räumt die vorherige Wiedergabe dieser Serie auf. Liegt schon eine Zieldatei vor, prüfe sie mit `verify-backup` oder wähle einen neuen Dateinamen.

Ein Sicherungspunkt kann offene Zahlungen oder ausstehende Anbieterantworten enthalten. In diesem Fall bricht der Export vor der Abgabe der Archivdatei ab. Kläre den Vorgang auf der Quelle und setze einen neuen Punkt. Ist die Quelle verloren, verwende den letzten nachweislich verwendbaren Stand und gleiche auch den Zeitraum bis zum Ausfall ab.

Folge der normalen [Wiederherstellung mit Abgleich](recovery.md). Prüfe das Archiv an einer zweiten Datenbank. Gleiche spätere Zahlungen, Lieferungen, Rechteänderungen und Löschungen vor der Freigabe mit unabhängigen Belegen ab. Bei Lücken bleiben die betroffenen Vorgänge gesperrt. Sicherungspunkte und Exporte ändern den Zeitstempel der letzten geprüften Sicherung der Installation nicht.
