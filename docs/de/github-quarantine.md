# Eine unabhängig geprüfte Änderung übernehmen

Der [Quarantäne-Leser](../../apps/server/src/github-quarantine.ts) ist
standardmäßig inaktiv. Er übergibt eine Änderung an den
[GitHub-Adapter](github-forge.md), solange der Zweig für den Lauf auf GitHub
noch fehlt. Erst mit einer vertrauenswürdigen Quelle für lokale Änderungen
und einer unabhängigen Prüfstelle aktivieren. Der [lesende Gast](sandboxd.md)
erstellt keine solchen Änderungen. Seine Ausgabe `pass`, eine Aufgabenbeschreibung
oder die eigene Freigabe des Agenten reichen nicht aus.

## Zuständigkeiten und Dateien

Prüfstelle, Importdienst und GitHub-Dienst brauchen getrennte Linux-Konten ohne
Root-Rechte. Nur die jeweils genannten Beteiligten dürfen die Verzeichnisse sehen.

1. Die Prüfstelle bezieht das vollständige Ziel aus der autorisierten Aufgabe
   und der Repository-Anbindung. Sie muss die genauen Ersatzinhalte mit dem
   festgelegten Basisstand vergleichen, den Laufzweig prüfen und alle nötigen
   lokalen Prüfungen eigenständig abschließen. Keine ungeprüften Eingaben
   signieren oder Projektskripte auf dem Host starten. Nur die Prüfstelle
   besitzt den eigenen privaten Ed25519-Schlüssel.
2. Der [Importdienst](../../apps/server/src/github-quarantine-collect.ts)
   erhält nur den signierten Bericht, einen fest hinterlegten öffentlichen
   Schlüssel und einen separaten Schlüssel für das Siegel. Ohne Netzwerk,
   GitHub-Zugangsdaten, Signierdienst und Datenbankzugriff betreiben. Die
   Eingabe unter `/run/cf-github-checks` schreibgeschützt einhängen. Den
   öffentlichen Ed25519-Schlüssel der Prüfstelle unter `CF_SECRET_DIR`
   (Standard `/run/secrets`) als `github-quarantine-checks` hinterlegen.
   Das Format ist SPKI DER mit 44 Byte. Keinen Schlüssel aus dem
   Berichtsverzeichnis übernehmen.
3. Nur Importdienst und GitHub-Dienst erhalten in ihren jeweiligen Secret-Verzeichnissen
   einen separaten Zufallsschlüssel `github-quarantine` mit 32 Byte als 64
   kleine Hexadezimalzeichen. Für Eingaben und Schlüssel Modus 0400 oder 0440
   verwenden. Unter `/run/cf-github-quarantine` ein dauerhaftes Verzeichnis des
   Importdienstes mit Modus 0750 und eigener gemeinsamer Gruppe einhängen.
   Der GitHub-Dienst erhält nur Lesezugriff. Worker und Gäste erhalten keinen Zugriff.

## Signierter Bericht und Import

Die Prüfstelle schreibt `report.json` als UTF-8-Ausgabe von `JSON.stringify`
ohne abschließenden Zeilenumbruch. Die separate Ed25519-Signatur über genau
diese Bytes liegt als `report.sig` mit 64 rohen Byte vor. Der Bericht ist
höchstens 192 KiB groß und enthält genau die folgenden Felder.

| Feld              | Geprüfter Wert                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`        | `cf-github-checks-v1`                                                                                                                                                                   |
| `origin`, `epoch` | Genaue HTTPS-Adresse der Anwendung und UUID der Installationsepoche                                                                                                                     |
| `ref`             | `refs/heads/cf/<runId>`                                                                                                                                                                 |
| `target`          | [GithubQuarantineTarget](../../packages/core/src/github-quarantine.ts) mit vollständiger Anbindung, Lauf-ID und Bindung an den Vorschlag                                                |
| `evidence`        | [GithubQuarantineEvidence](../../packages/core/src/github-quarantine.ts) mit Basis-Commit, `createdAt` in UTC-Millisekunden, `checks` mit Wert `passed` und den geprüften Ersatzdateien |

Zulässig sind nur vorhandene reguläre Textdateien im freigegebenen Verzeichnis.
Der [Dateivertrag](../../packages/contracts/src/repository-source.ts) begrenzt
die Auswahl auf 16 Dateien mit je 16 KiB und insgesamt 64 KiB. Inhalte zusätzlich
auf Geheimnisse prüfen. Kein Feld akzeptiert einen Ziel-Commit, eine Anweisung,
eine Freigabe, einen Shell-Befehl oder ein frei gewähltes Git-Ziel.

Im freigegebenen Offline-Labor für den Importdienst `CF_ORIGIN`, `CF_EPOCH`
und `CF_GITHUB_QUARANTINE=1` setzen. Im geprüften Projektverzeichnis
`node apps/server/src/github-quarantine-collect.ts` ausführen. Import und
Leser lehnen Zeitstempel in der Zukunft sowie mindestens eine Stunde alte
Belege ab. Pro genauem Ziel entsteht einmalig ein Datensatz. Ein fehlgeschlagener
Schreibvorgang kann die weitere Verarbeitung blockieren. Vor der Wiederherstellung
die Ursache prüfen. Dateien als vertraulichen Quelltext schützen und abgelaufene
Datensätze gemäß der lokalen Aufbewahrungsregel entfernen.

Der GitHub-Dienst verlangt `CF_GITHUB_APP=1` und `CF_GITHUB_QUARANTINE=1`. Der
GitHub-Adapter prüft Siegel, aktuellen Basisstand und Originaldateien. Er berechnet
den direkten Folge-Commit und die Prüfsumme der Änderung vor der Durchsicht.
Eine Veröffentlichung verlangt zusätzlich die aktuelle Freigabe genau dieses
Stands und das Recht `merge`. Der Import allein ruft GitHub nicht auf.

`node --test tests/fast/github-quarantine.test.ts` prüft die Übergabe an den
Adapter mit erfundenen Daten. Git-Proxy, tatsächliche Projektprüfungen,
Linux-Mounts und GitHub-Veröffentlichung bleiben gesondert abzunehmen.
