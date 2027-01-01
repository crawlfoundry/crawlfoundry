# Optional updates for self-hosted installations · Optionale Updates für eigene Installationen

Status: Accepted · Angenommen. The commands are `check-channel` and `apply-channel`.

## English

### Context

Today the operator supplies the new package. The [release checks](../../CONTRIBUTING.md) distinguish local builds from signed releases. The [controller](../../deploy/update.ts) checks the predecessor and schema, pending work, reservations, disk space and service definitions. It drains work and verifies an encrypted backup by restoring a temporary copy before migration. There is no channel for discovering or scheduling releases.

### Manual updates from signed images

The signed installer is a complete manual update path on AMD64 and ARM64. Before granting it Docker access, verify its digest with Cosign against the GitHub Actions issuer and the exact project workflow on main. During packaging the same check binds each earlier installer to its version, schema, ordered migration names and hashes, and service images. An exact prefix allows skipping releases. Verify the installed images and live history, restore a fresh backup in isolation and resume only with the same package and archive. An interruption after migration requires recovery or completion, never a downgrade.

The 168-hour endurance requirement applies to the stable designation. The independent key, stable channel checks and [source update rules](0026-source-updates.md) remain unchanged. A signed image alone grants no permission for unattended updates.

### Proposed decision

1. **Keep manual updates as the default.** No background requests. Offer a local check on demand, then optional scheduled notifications. Only the host operator can enable installation during a maintenance window. Keep Docker access and recovery keys outside the web app. Never send installation IDs, versions or workspace data with a check. The chosen host sees the request IP.
2. **Publish once.** Start with GitHub Releases for versioned packages, evidence and release notes. A Hetzner mirror gives control over availability and access logs but requires maintaining a second copy of the same signed files. Choose one source explicitly, with no silent fallback. Image pulls still use the registry named in the signed release. Keep signing keys off distribution servers. An outage postpones new updates and leaves the running system alone.
3. **Verify before execution.** A trusted local tool checks a separately signed stable index against an independently pinned public key. Bind sequence, expiry, version, supported predecessors, schema, platform, automation eligibility and file hashes. Reject stale, conflicting or downgraded targets. Verify downloads before extraction and check the existing [Ed25519 release and image signatures](../../deploy/attestation.ts) before starting the new controller. Require independent confirmation for key replacement.
4. **Preview the release.** Show the installation administrator the current and target versions, publication date, new features, fixes, breaking changes, required steps and expected downtime. Include German and English notes in the signed package. Show the last backup and its verification separately. A preview never starts an update.
5. **Check compatibility locally.** Compare the target requirements with the installed version, schema, platform, images and enabled services. Report **compatible**, **blocked** or **unknown**, with reasons and the next step for each unresolved check. For example, identify a required intermediate release or ask the operator to restore database connectivity and check again. Missing evidence leaves compatibility unknown. Invalid signatures block the release. Only a compatible target can proceed. Recheck immediately before installation, including free space, pending jobs and reservations.
6. **Allow separate opt-ins for patches and feature releases.** Enabling patches alone never installs new features. Each automatic update requires explicit eligibility in the signed release metadata, a supported upgrade path, unchanged schema and PostgreSQL image, and no migration or manual intervention. Local builds and breaking changes stay manual. Every update requires a fresh encrypted backup and a successful test restore before migration or switching services. Stop on failure and notify the operator.
7. **Use one installation path.** For offline use, transfer the signed index, package, evidence and all required images, preload the exact image digests and run the same checks locally with `update --offline`. Missing files stop the update. Offline systems learn about withdrawals only on the next import.

### Consequences

Allow for downtime. Keep the prior package, a new archive outside the installation and a separate recovery key. If `update.json` remains, stop automation and repeat `update` with the same target package, installation and archive. Check readiness and schema. Never roll back automatically after migration. If continuation fails, stop the source, [restore into a new directory](../public/installation.md), reconcile access changes and external effects, then run `resume`. Later writes may be lost.

Ship checks first. Enable unattended installation only after testing tampered and expired releases, offline image lookup, interrupted upgrades and recovery behind both proxies.

## Deutsch

### Ausgangslage

Heute stellt der Betreiber das neue Paket bereit. Die [Freigabeprüfung](../../CONTRIBUTING.md) unterscheidet lokale Builds und signierte Releases. Der [Controller](../../deploy/update.ts) prüft Vorgängerversion und Schema, offene Aufträge, Reservierungen, Speicherplatz und Dienstdefinitionen. Er hält die Verarbeitung an und prüft vor der Migration eine verschlüsselte Sicherung durch eine temporäre Wiederherstellung. Ein Kanal für Versionshinweise oder geplante Updates fehlt.

### Manuelle Updates mit signierten Images

Der signierte Installer ist auf AMD64 und ARM64 ein vollwertiger manueller Updateweg. Prüfe vor dem Docker-Zugriff mit Cosign die genaue Kennung, den Aussteller GitHub Actions und den Freigabeablauf des Projekts auf main. Beim Paketbau verbindet dieselbe Prüfung jeden früheren Installer mit Version, Schemastand, Reihenfolge, Namen und Prüfsummen der Datenbankschritte und den Images der Dienste. Stimmen alle bisherigen Schritte überein, kannst du Versionen überspringen. Das Update prüft die installierten Images und die Datenbank, spielt eine neue Sicherung getrennt zur Probe ein und setzt nur mit demselben Paket und Archiv fort. Nach der Umstellung bleiben Fortsetzen oder Wiederherstellen. Eine Rückstufung ist ausgeschlossen.

Die 168 Stunden Dauerlauf gelten für die Bezeichnung stabil. Der eigene Schlüssel, die Prüfungen im stabilen Kanal und die [Regeln für Quellbauten](0026-source-updates.md) bleiben unverändert. Die Signatur eines Images erlaubt allein keine automatischen Updates.

### Vorgeschlagene Entscheidung

1. **Manuelle Updates bleiben Standard.** Es gibt keine Hintergrundanfragen. Zuerst kommt eine lokale Prüfung auf Abruf, danach optional ein regelmäßiger Hinweis. Nur der Serverbetreiber darf die Installation im Wartungsfenster aktivieren. Docker-Zugriff und Wiederherstellungsschlüssel bleiben außerhalb der Webanwendung. Die Abfrage übermittelt weder Installationskennung noch Version oder Arbeitsbereichsdaten. Der gewählte Anbieter sieht die IP-Adresse der Anfrage.
2. **Einmal veröffentlichen.** Für den Start reichen GitHub Releases mit versionierten Paketen, Nachweisen und Änderungshinweisen. Ein eigener Spiegel bei Hetzner gibt Kontrolle über Verfügbarkeit und Zugriffsprotokolle, erfordert aber die Pflege einer zweiten Kopie derselben signierten Dateien. Die gewählte Quelle bleibt verbindlich. Images kommen weiterhin aus der im signierten Release genannten Registry. Signaturschlüssel bleiben von den Downloadservern getrennt. Bei einem Ausfall verschieben sich neue Updates. Die laufende Installation bleibt in Betrieb.
3. **Vor der Ausführung prüfen.** Ein vertrauenswürdiges lokales Werkzeug prüft das separat signierte Verzeichnis stabiler Versionen mit einem unabhängig hinterlegten öffentlichen Schlüssel. Die Signatur umfasst Folgenummer, Ablaufdatum, Version, unterstützte Vorgänger, Schema, Plattform, Freigabe für Automatik und Dateiprüfsummen. Veraltete oder widersprüchliche Angaben und Rückstufungen sperren das Update. Downloads vor dem Entpacken prüfen, die bestehenden [Ed25519-Signaturen für Release und Images](../../deploy/attestation.ts) vor dem Start des neuen Controllers. Schlüsselwechsel erfordern eine unabhängige Bestätigung.
4. **Release vorab anzeigen.** Der Administrator der Installation sieht die aktuelle und die neue Version, Veröffentlichungsdatum, neue Funktionen, Fehlerbehebungen, inkompatible Änderungen, notwendige Schritte und erwartete Ausfallzeit. Deutsche und englische Hinweise gehören ins signierte Paket. Letzte Sicherung und letzte erfolgreiche Prüfung getrennt anzeigen. Die Vorschau startet kein Update.
5. **Kompatibilität lokal prüfen.** Die Anforderungen der Zielversion mit installierter Version, Schema, Plattform, Images und aktiven Diensten vergleichen. Das Ergebnis lautet **kompatibel**, **gesperrt** oder **unbekannt**. Für jeden offenen Punkt Grund und nächsten Schritt nennen, etwa eine erforderliche Zwischenversion oder die Aufforderung, die Datenbankverbindung wiederherzustellen und erneut zu prüfen. Bei fehlenden Nachweisen bleibt die Kompatibilität unbekannt. Ungültige Signaturen sperren das Release. Nur kompatible Versionen dürfen installiert werden. Unmittelbar davor erneut prüfen, einschließlich Speicherplatz, offener Aufträge und Reservierungen.
6. **Automatik für Patches und neue Funktionen getrennt aktivieren.** Wer nur Patches zulässt, erhält keine neuen Funktionen automatisch. Jedes automatische Update erfordert eine ausdrückliche Freigabe in den signierten Release-Daten, einen unterstützten Versionswechsel und ein unverändertes Schema und PostgreSQL-Image. Es darf weder Migrationen noch manuelle Schritte erfordern. Lokale Builds und inkompatible Änderungen bleiben manuell. Jedes Update erfordert vor der Migration oder dem Dienstwechsel eine neue verschlüsselte Sicherung und eine erfolgreiche Testwiederherstellung. Bei Fehlern abbrechen und den Betreiber benachrichtigen.
7. **Ein Installationsweg.** Offline das signierte Verzeichnis, Paket, Nachweise und alle erforderlichen Images übertragen. Die Images mit den exakten Digests vorladen und dieselben Prüfungen lokal mit `update --offline` durchführen. Fehlende Dateien stoppen das Update. Von zurückgezogenen Versionen erfährt ein Offline-System erst beim nächsten Import.

### Folgen

Ausfallzeit einplanen. Bisheriges Paket aufbewahren, ein neues Archiv außerhalb der Installation anlegen und den Wiederherstellungsschlüssel getrennt sichern. Bleibt `update.json` bestehen, Automatik stoppen und `update` mit demselben Zielpaket, derselben Installation und demselben Archiv wiederholen. Betriebsbereitschaft und Schema prüfen. Nach einer Migration nie automatisch zurückrollen. Scheitert die Fortsetzung, die Quelle stoppen, [in ein neues Verzeichnis wiederherstellen](../public/de/installation.md), Rechteänderungen und externe Vorgänge abgleichen und erst dann `resume` ausführen. Spätere Änderungen können verloren gehen.

Zuerst die Versionsprüfung ausliefern. Die automatische Installation erst nach Tests mit manipulierten und abgelaufenen Releases, lokal verfügbaren Images ohne Netz, unterbrochenen Updates und Wiederherstellung hinter beiden Proxys freigeben.
