# Signed updates · Signierte Updates

## Stable channel · Stabiler Kanal

**English.** Run commands on the installation host as its operator. Nothing runs in the background by default. Keep the current package, its evidence and the recovery key. Obtain the Ed25519 public key independently of the download host. Choose one HTTPS directory, for example `https://github.com/OWNER/REPOSITORY/releases/latest/download` or your own mirror. The host sees your IP. Checks send no installation, version or workspace identifiers.

**Deutsch.** Führe die Befehle als Betreiber auf dem Installationsrechner aus. Standardmäßig läuft keine Hintergrundabfrage. Bewahre das bisherige Paket, seine Nachweise und den Wiederherstellungsschlüssel auf. Beschaffe den öffentlichen Ed25519-Schlüssel unabhängig vom Downloadserver. Wähle ein HTTPS-Verzeichnis, etwa `https://github.com/OWNER/REPOSITORY/releases/latest/download` oder einen eigenen Spiegel. Der Betreiber sieht deine IP. Die Abfrage übermittelt keine Installations-, Versions- oder Arbeitsbereichskennung.

```sh
site="$HOME/crawl/instance"
controller="$PWD/dist/cf.mjs"
channel="https://updates.example/stable"
export CF_RELEASE_PUBLIC_KEY="$HOME/crawl/keys/release.pem"
node "$controller" check-channel --home "$site" --source "$channel"
```

**English.** Replace the example paths and address. The installed controller checks `stable.json`, `stable.sig` and the named archive. It verifies sequence, expiry, archive size and hash, the signed package and image attestations. It stores the latest accepted index identity in `stable-state.json` and verified releases under `updates/VERSION` in the installation. Keep these private. Review the signed notes in your language, compatibility, downtime, last backup and last test restore. Checking never launches the new controller.

**Deutsch.** Ersetze Beispielpfade und Adresse. Der installierte Controller prüft `stable.json`, `stable.sig` und das darin genannte Archiv. Er kontrolliert Folgenummer, Ablauf, Größe, Prüfsumme sowie Paket- und Image-Signaturen. Die Kennung des zuletzt akzeptierten Verzeichnisses speichert er in `stable-state.json`, geprüfte Versionen unter `updates/VERSION` in der Installation. Halte diese Dateien privat. Prüfe die signierten Hinweise in deiner Sprache, Kompatibilität, Ausfallzeit, letzte Sicherung und letzte Testwiederherstellung. Die Prüfung startet den neuen Controller nie.

## Manual installation · Manuelle Installation

**English.** Proceed only with `status: available`. Replace 17 with the exact `sequence` you reviewed. Reserve a new backup file in an owner-only directory outside the installation. Add `--key FILE` if you use a custom recovery key. Stop and drain agent jobs before maintenance.

**Deutsch.** Fahre nur bei `status: available` fort. Ersetze 17 durch die geprüfte `sequence`. Reserviere eine neue Sicherungsdatei in einem privaten Verzeichnis außerhalb der Installation. Ergänze bei einem eigenen Wiederherstellungsschlüssel `--key DATEI`. Pausiere Agentenaufträge vor der Wartung und lass sie abschließen.

```sh
sequence=17
archives="$HOME/crawl/archives"
mkdir -p -m 700 "$archives"
archive="$archives/previous-$sequence.cfb"
node "$controller" apply-channel --home "$site" --source "$channel" \
  --sequence "$sequence" --confirm --archive "$archive"
```

**English.** Installation rechecks the offer and the local state. A changed offer needs a new review. The verified controller obtains the exact signed image digests, drains work and restores a fresh encrypted backup in quarantine before migration. On success use the reported `controller` for subsequent operations and retain its `evidence` path. Check `status` and the site before restarting optional [agents](agent-key.md).

**Deutsch.** Die Installation prüft Angebot und lokalen Zustand erneut. Bei einem geänderten Angebot ist eine neue Prüfung nötig. Der geprüfte Controller besorgt die Images mit den signierten Digests, hält die Verarbeitung an und stellt vor der Migration eine neue verschlüsselte Sicherung in Quarantäne wieder her. Verwende danach den ausgegebenen `controller` für weitere Befehle und bewahre den Pfad `evidence` auf. Prüfe `status` und die Website, bevor du optionale [Agenten](de/agent-key.md) wieder startest.

## Separate opt-ins · Getrennte Freigaben

**English.** For notifications only, schedule the following command in your existing host scheduler. Send its output to your monitoring system. A newly available offer prints once and writes `last-update-notice.json` inside the installation. No mail is sent by the controller. Failures still produce output.

**Deutsch.** Für reine Benachrichtigungen plane den folgenden Befehl auf dem Server ein. Leite seine Ausgabe an deine Überwachung weiter. Ein neues verfügbares Angebot erscheint einmal in der Ausgabe und in `last-update-notice.json` in der Installation. Der Controller versendet keine E-Mail. Fehler bleiben sichtbar.

```sh
node "$controller" check-channel --home "$site" --source "$channel" --notify
```

**English.** For unattended installation, first test recovery and interruption handling behind your proxy. Schedule a separate invocation only during maintenance. Use `patch` solely for security and bug fixes or `feature` solely for compatible feature releases. To approve both, schedule each independently at different times. The expected downtime must fit the remaining UTC window. Supply the currently installed signed predecessor on the first run. Subsequent runs use the matching cached release. Never overlap backups or maintenance jobs.

**Deutsch.** Prüfe vor unbeaufsichtigten Installationen Wiederherstellung und Abbrüche hinter deinem Proxy. Plane einen eigenen Aufruf ausschließlich während der Wartung. Wähle `patch` nur für Sicherheits- und Fehlerkorrekturen oder `feature` nur für kompatible Funktionsupdates. Für beide Freigaben richte getrennte Termine ein. Die erwartete Ausfallzeit muss ins verbleibende UTC-Zeitfenster passen. Übergib beim ersten Lauf den installierten signierten Vorgänger. Danach verwendet der Controller das passende gespeicherte Paket. Vermeide parallele Sicherungen oder Wartungen.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch CF_UPDATE_WINDOW_UTC=03:00-04:00 \
node "$controller" apply-channel --home "$site" --source "$channel" --automatic \
  --archive "$archives/pre-update-$(date -u +%Y%m%dT%H%M%SZ).cfb"
```

**English.** Without these opt-ins, leave the timers disabled. Exit 0 indicates `current`, `available` or `installed`. Exit 2 indicates a blocked or uncertain check or a deferred schedule. Read `next`. Exit 1 indicates an error. Stop automatic runs on error and alert the operator. Missing evidence, changes to the schema or PostgreSQL image, manual release steps and an unverified backup prevent unattended installation. The controller also compares running containers with the expected images. A running agent defers automatic maintenance because restarting it requires approval.

**Deutsch.** Ohne diese Freigaben bleiben die Zeitpläne deaktiviert. Exitcode 0 steht für `current`, `available` oder `installed`. Code 2 bedeutet eine gesperrte oder unklare Prüfung oder eine verschobene Ausführung. Lies den Hinweis unter `next`. Code 1 bedeutet einen Fehler. Halte dann die Automatik an und benachrichtige den Betreiber. Fehlende Nachweise, Änderungen an Schema oder PostgreSQL-Image, manuelle Schritte und eine ungeprüfte Sicherung schließen die Automatik aus. Der Controller gleicht auch die laufenden Container mit den erwarteten Images ab. Bei laufendem Agentendienst verschiebt er die automatische Wartung, da der Neustart eine Freigabe erfordert.

### Before stopping services · Vor dem Anhalten der Dienste

**English.** Use the controller matching the installed version. Automatic updates check running images and service health both before and after the image downloads. Immediately before maintenance the signed index must still be valid and the expected downtime must still fit the UTC window. A controller without this final check, an expired window or a failed active profile defers the update before any drain or backup. Downloaded images may remain cached.

**Deutsch.** Verwende den Controller der installierten Version. Automatische Updates prüfen laufende Images und den Zustand der Dienste vor und nach den Image-Downloads. Unmittelbar vor Wartungsbeginn muss der signierte Index noch gültig sein und die erwartete Ausfallzeit ins übrige UTC-Fenster passen. Fehlt dem Zielcontroller diese letzte Prüfung, ist das Fenster abgelaufen oder fällt ein aktiver Dienst aus, wird das Update vor der Arbeitspause und Sicherung verschoben. Geladene Images können im lokalen Speicher bleiben.

## Offline and recovery · Offline und Wiederherstellung

**English.** Offline, transfer all three files together, preload the signed image digests and pass the local directory as `--source` with `--offline` to both commands. Withdrawals become visible only on the next import. After independently confirming a key replacement, pass `--trust-key HEX --confirm` to `check-channel` with the SHA-256 fingerprint of the new public key in DER SubjectPublicKeyInfo format. Keep the sequence increasing.

**Deutsch.** Übertrage offline alle drei Dateien zusammen und lade die signierten Image-Digests vorab. Verwende bei beiden Befehlen das lokale Verzeichnis als `--source` zusammen mit `--offline`. Rücknahmen erkennst du erst beim nächsten Import. Bestätige einen Schlüsselwechsel unabhängig. Übergib dann bei `check-channel` mit `--trust-key HEX --confirm` den SHA-256-Fingerabdruck des neuen öffentlichen Schlüssels im DER-Format SubjectPublicKeyInfo. Die Folgenummer muss weiter steigen.

**English.** Before migration a failed test restore resumes the previous version. After migration starts there is no automatic rollback. If `update.json` remains, stop automation. Inspect its `after.version`, `phase` and `path`. Resume with the exact verified controller, archive and recovery key. Replace the sample version and archive path. For automatic upgrades, a failed enabled profile or mismatched running image keeps the marker at `start`. Repair the service or image and resume explicitly. This repeats startup and verification without repeating the migration. Disabled profiles are ignored.

**Deutsch.** Scheitert vor der Migration die Testwiederherstellung, startet die bisherige Version wieder. Ab Migrationsbeginn gibt es keine automatische Rückkehr. Bleibt `update.json` bestehen, stoppe die Automatik und prüfe `after.version`, `phase` sowie `path`. Setze mit demselben geprüften Controller, Archiv und Wiederherstellungsschlüssel fort. Ersetze Beispielversion und Archivpfad. Bei automatischen Updates bleibt die Phase auf `start`, wenn ein aktivierter Dienst ausfällt oder ein falsches Image läuft. Behebe den Fehler und setze das Update ausdrücklich fort. Der Controller wiederholt Start und Prüfung. Die Migration bleibt abgeschlossen. Deaktivierte Profile werden übersprungen.

```sh
target="$site/updates/1.0.10"
CF_RELEASE_EVIDENCE="$target/evidence" \
node "$target/dist/cf.mjs" update --home "$site" --archive "$archive" --offline
```

**English.** If continuation fails, keep the old and new packages. Stop the source, [restore the verified backup into a new directory](installation.md#back-up-update-and-recover) with the matching package, reconcile access and external actions, then resume explicitly. Later writes may be lost.

**Deutsch.** Scheitert die Fortsetzung, behalte beide Pakete. Stoppe die Quelle, [stelle die geprüfte Sicherung mit dem passenden Paket in einem neuen Verzeichnis wieder her](de/betrieb.md), gleiche Zugriffsänderungen und externe Vorgänge ab und setze gezielt fort. Spätere Änderungen können verloren gehen.

## Local package preview · Lokale Paketvorschau

### English

Use the installed controller and the [signed preview procedure](installation.md). Set the following additional variables in the same shell for this check only. Keep the public key independent of both packages.

### Deutsch

Verwende den installierten Controller und die [Anleitung zur signierten Vorschau](de/betrieb.md#signiertes-update-vorab-prüfen). Setze die folgenden zusätzlichen Variablen in derselben Shell nur für diese Prüfung. Bewahre den öffentlichen Schlüssel unabhängig von beiden Paketen auf.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch \
node dist/cf.mjs check-update --home "$HOME/crawl/instance" --package "$NEW_DIST"
```

### Reading the result

Exit 0 means compatible. Require `matchesPolicy: true` separately. The default `manual` never matches. Select `patch` for fixes within a minor version or `feature` for new features in a higher minor version of the same major. Each matches only its own class. Missing or invalid predecessor proof, different installed images, changed schema or a backup without current verification keep the offer manual. Check the original installed package and evidence if the result is unexpected.

For either class, include `automation` (the class), `downtimeMinutes` (nonnegative integer) and the publication date in the signed release notes. Both languages need lists for `features`, `fixes`, `security`, `breaking` and `steps`. Leave the last two empty only when no breaking change or intervention applies. Patches require fixes or security changes and no features. The preview neither checks a channel for withdrawals nor installs anything. Always recheck and use the normal update procedure with a fresh encrypted backup and test restore.

### Ergebnis lesen

Exitcode 0 bedeutet kompatibel. Prüfe zusätzlich, ob `matchesPolicy: true` vorliegt. Der Standard `manual` gibt nichts automatisch frei. `patch` gilt ausschließlich für Korrekturen innerhalb derselben Nebenversion, `feature` ausschließlich für neue Funktionen einer höheren Nebenversion derselben Hauptversion. Fehlende oder ungültige Vorgängernachweise, abweichende installierte Images, Schemawechsel oder eine Sicherung ohne aktuelle Prüfung erfordern eine manuelle Entscheidung. Prüfe bei unerwarteten Ergebnissen das ursprüngliche Paket und seine Nachweise.

Für beide Klassen brauchen die signierten Hinweise `automation` (die Klasse), `downtimeMinutes` (ganze Minuten ab null) und das Veröffentlichungsdatum. Beide Sprachen benötigen Listen für `features`, `fixes`, `security`, `breaking` und `steps`. Lass die letzten beiden nur leer, wenn weder inkompatible Änderungen noch Eingriffe anstehen. Patches benötigen Fehler- oder Sicherheitskorrekturen und dürfen keine neuen Funktionen enthalten. Die Vorschau prüft keinen Kanal auf Rücknahmen und installiert nichts. Prüfe vor dem Update erneut und verwende den regulären Ablauf mit neuer verschlüsselter Sicherung und Testwiederherstellung.
