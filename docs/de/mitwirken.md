# Mitwirken

[English](../../CONTRIBUTING.md)

Beginne mit der [Einrichtung](README.md). Verwende im Projektverzeichnis die über Corepack festgelegte pnpm-Version. Du brauchst keine Zugangsdaten zu einer vorhandenen Datenbank.

| Befehl               | Umfang                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`         | Format, strikte Typprüfung, typbewusstes Lint, Importgrenzen und Fehlerproben                                                      |
| `pnpm verify`        | Schnelle Prüfungen, produktiver Web-Build, HTTP, MCP, Datenbank und Browser                                                        |
| `pnpm test:db`       | Schemaabgleich, Migration, temporäre PostgreSQL-Instanzen, Konkurrenz, Prozessabbruch, Rechte und Wiederanlauf                     |
| `pnpm test:restore`  | Erneuter Build und Integrationstests mit einer Kopie des Vorgängerschemas. Eine befüllte Sicherung prüft Widerrufe und Löschungen. |
| `pnpm measure:types` | Dauer für Kaltstart, Text- und Vertragsänderung in einer temporären Kopie                                                          |
| `pnpm test:release`  | Zusätzliche Freigabeprüfungen. Fehlende Nachweise sperren die Freigabe.                                                            |

## Ein Feld ergänzen

1. Ändere das [Audit-Schema](../../packages/database/src/audit-schema.ts). Erzeuge per `pnpm --filter @crawlfoundry/database generate --name describe_change` die Migration. Prüfe das SQL und füge jede neue Datei genau einmal am Ende der [Migrationsliste](../../packages/database/src/history.ts) hinzu. Beachte bei nummerierten Dateien die Reihenfolge im Drizzle-Journal. Bestehende Migrationen und ihre Positionen bleiben unverändert.
2. Folge `warningCount` durch [Abfrage](../../packages/database/src/audit.ts) und [Vertrag](../../packages/contracts/src/audit.ts). Prüfe Fachfunktion, REST und MCP. Teste, dass ein privates Nachbarfeld nie nach außen gelangt.
3. Zeige das Feld in der [Oberfläche](../../apps/web/src/audit.tsx). Aktualisiere beide Sprachen gemeinsam. Prüfe fehlende Werte, verweigerten Zugriff und eine verspätete Antwort.
4. Führe die Prüfungen aus und beschreibe Wirkung und offene Punkte. Änderungen an Rechten, Abrechnung, Migrationen und öffentlichen Verträgen brauchen eine ausdrückliche Prüfung. Halte private Protokolle und fremde Daten aus Beiträgen heraus.

Verwende nur synthetische Testdaten. Melde Sicherheitsprobleme über den [privaten Meldeweg](../../SECURITY.md).

## Lokaler Build und signierte Versionen

Für die eigene Installation gilt das [Betriebshandbuch](betrieb.md). `pnpm test:install:fresh` prüft eine frische Linux-Installation. `pnpm test:install:browser` ergänzt das Update hinter beiden Proxys. Beide Tests verwenden eigene temporäre Daten.

`pnpm package` erstellt ein lokales Paket. Für die Prüfung verweist `CF_RELEASE_PUBLIC_KEY` auf eine unabhängig beschaffte Datei mit dem öffentlichen Ed25519-Schlüssel. In einem gesonderten Verzeichnis `CF_RELEASE_EVIDENCE` liegen die unveränderte `release.json`, ihre Signatur `release.sig`, `measurements.jsonl` und die Signaturen `app.sig`, `worker.sig`, `browser.sig`. Maßgeblich sind [Nachweise und Signaturformat](../../deploy/attestation.ts) sowie [die Prüfung des Quellstands](../../tools/release.ts). Der Paket-Hash erfasst den Inhalt von `dist`. Nachweise gehören außerhalb dieses Ordners. Prüfe mit `pnpm test:release` den sauberen Commit samt lokal geladenen Images und verifiziere das Paket vor dem Start der CLI unabhängig. Setze beide Variablen bei Installation, Wiederherstellung und Aktualisierung für die signierten Images. Laufende Dienste benötigen sie nicht. Fehlende Nachweise sperren die Freigabe. Ein lokaler Build belegt keine Freigabe.
