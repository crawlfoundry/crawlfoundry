# Sicherung wiederherstellen

Diese Seite hilft nach dem Verlust eines Servers, bei einem Umzug oder nach einem gescheiterten Update. [Lege zuerst Sicherungen an und prüfe sie](installation.md#sichern-und-aktualisieren). Zu einem Zeitpunkt zwischen zwei Sicherungen führt [Einen benannten Datenbankstand wiederherstellen](wal.md).

Die Sicherung hilft bei Fehlern, beschädigten Daten und misslungenen Updates. Geht der ganze Rechner verloren, geht auch die lokale Sicherung verloren. Nutze dafür einen zweiten Ablageort auf einem anderen Gerät oder kopiere die Archive dorthin. Bewahre den Wiederherstellungsschlüssel getrennt auf.

Kopiere die Archive vor dem Stoppen mit `backup-export --directory ORDNER` oder nimm eine geprüfte `.cfb` vom zweiten Ablageort. Die [Kopierbeispiele](installation.md#sichern-und-aktualisieren) zeigen beide Installationswege. Für `verify-backup` und `restore` brauchst du den ursprünglichen Schlüssel. Nach der Freigabe sichert sich die wiederhergestellte Installation selbst. Bewahre auch ihren neuen Schlüssel getrennt auf.

## Zur vorherigen Version zurückkehren

**Fertige Images.** Wiederhole zuerst denselben [Update-Befehl](installation.md#fertige-images-aktualisieren). Musst du zurück, stoppe die Installation und behalte ihr Volume. Setze `IMAGE` auf die geprüfte Adresse des Installers von vor der Aktualisierung. Setze `FILE` auf den angezeigten Dateinamen mit der Endung `.cfb` ohne Ordner und `ARCHIVE` auf einen neuen vollständigen Dateipfad in einem privaten Ordner. Ersetze `crawlfoundry` durch den Namen deiner Installation. Kopiere die Sicherung in Bash aus dem Volume.

```sh
(umask 077 && set -C && docker run --rm --network none \
  --mount type=volume,source=crawlfoundry,target=/source,readonly \
  --entrypoint cat "$IMAGE" "/source/updates/$FILE" > "$ARCHIVE")
```

Fahre nur fort, wenn das Kopieren gelungen ist. Folge unten der Anleitung für Docker mit dem ursprünglichen Schlüssel und einem neuen Volume. Gib bei `--from` denselben Namen der Quelle an. Gleiche spätere Änderungen, Widerrufe und Käufe ab, bevor du die Kopie freigibst.

Stoppe die aktualisierte Installation mit dem dazugehörigen Paket. Bewahre ihr Verzeichnis und ihre Daten für den Abgleich auf. Wechsle für die drei Befehle unten zum **alten Paket**. Setze `ARCHIVE` auf die geprüfte `.cfb`, die `update --archive` vor der Umstellung angelegt hat. Nach einem [Update aus dem Quellcode](installation.md#aus-dem-quellcode-aktualisieren) liegt die Sicherung im Ordner `backups` neben der Installation, und das Update hat den Pfad des alten Pakets genannt. Führe `restore` damit aus, ersetze also `dist/cf.mjs` durch `.build/packages/KENNUNG/cf.mjs`. Bei den Befehlen danach findet `dist/cf.mjs` das alte Paket selbst. Nutze den ursprünglichen Schlüssel und ein **neues Verzeichnis**. Starte die alte Anwendung nie mit der aktualisierten Datenbank. Spätere Änderungen fehlen in der Sicherung. Gleiche sie ab, bevor du die Quelle mit `resume --from` stilllegst. Verwende entweder `crawler --enable` oder `crawler --contact crawler@deine-domain.example` mit deiner eigenen Kontaktadresse.

## In ein neues Verzeichnis wiederherstellen

Offene Bestellungen, Reservierungen und kostenpflichtige Agentenläufe können eine Wiederherstellung sperren. Starte `check-recovery` an der laufenden Quelle und kläre, was der Befehl nennt, zum Beispiel mit den [Belegen des Anbieters](invoice-check.md). Erstelle danach einen neuen Snapshot.

Stoppe die ursprüngliche Installation und verwende ein neues Zielverzeichnis. Alte Sitzungen, Schlüssel und Mitgliedschaften bleiben gesperrt. Mit `candidates` siehst du die Konto-ID, den Betreiberstatus und die Inhaberrollen zum Zeitpunkt der Sicherung. Gleiche spätere Rollenwechsel, Löschungen, Widerrufe und offene Vorgänge ab, bevor du `--reconciled` bestätigst. Ergänze für jedes später gelöschte Paket `--receipt HASH`. Übergib ein neues Passwort aus einer privaten Datei.

Bei einer Einzelinstallation ist der Betreiber in der Regel auch Inhaber der ausgewählten Organisation. Der Controller prüft beide Rollen an der gestoppten Quelle, bevor er sie stilllegt.

**Aus dem Quellcode oder mit dem signierten Paket**

```sh
node dist/cf.mjs restore --home "$HOME/crawl/recovered" --archive "$ARCHIVE" --key "$RECOVERY_KEY" --origin http://127.0.0.1:3100 --mode caddy
node dist/cf.mjs candidates --home "$HOME/crawl/recovered" --email "$OPERATOR_EMAIL"
node dist/cf.mjs resume --home "$HOME/crawl/recovered" --from "$HOME/crawl/instance" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

**Mit dem Docker-Installer auf demselben Rechner**

Verwende für `IMAGE` die [geprüfte Image-Adresse](installation.md#fertige-images-installieren) der ursprünglichen Installation. Die Vorabversion 0.0.2 zeigt in der Hilfe noch Verzeichnisse. Hier wählt `--name` das neue Volume und `--from` das alte, gestoppte Volume. Das Beispiel nimmt `crawlfoundry` als Quelle. `recovered` muss ein neuer, freier Name sein.

Setze `ARCHIVE` und `RECOVERY_KEY` auf die absoluten Pfade der vorhandenen Dateien. `OPERATOR_EMAIL` ist die Anmeldeadresse des Betreibers. Führe diese beiden Befehle in Bash aus und prüfe die angezeigten Konten und Rollen.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock --mount "type=bind,src=$ARCHIVE,dst=/backup.cfb,readonly" --mount "type=bind,src=$RECOVERY_KEY,dst=/recovery.key,readonly" "$IMAGE" restore --name recovered --archive /backup.cfb --key /recovery.key --origin http://127.0.0.1:3100 --mode caddy
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" candidates --name recovered --email "$OPERATOR_EMAIL"
```

**Erst nach dem Abgleich** darfst du das Ziel aktivieren. `resume` legt die Quelle dauerhaft still. Setze `ORG_ID` auf die bestätigte Organisations-ID aus `candidates` und `NEW_PASSWORD_FILE` auf den Pfad zu einer privaten, einzeiligen Passwortdatei. Ergänze bei Bedarf die oben genannten Löschbelege.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" resume --name recovered --from crawlfoundry --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --reconciled < "$NEW_PASSWORD_FILE"
```

Die Wiederherstellung setzt die Anmeldeepoche und das Passwort neu. Erstelle und prüfe anschließend sofort eine neue Sicherung. Erteile nur noch benötigte Zugänge erneut.

**Bisherige Berichte behalten.** Enthält die Sicherung die [integrierte Besucheranalyse](installation.md#optionale-besucheranalyse), nimmt das alte Skript nach der Wiederherstellung keine Besuche mehr an. Beim Trennen der Quelle löschst du ihre gespeicherten Berichte aus Crawl Foundry. Lass die Quelle in der Docker-Vorabversion 0.0.2 pausiert, wenn du den Verlauf brauchst. Bewahre die Sicherung und ihren Schlüssel auf, bis du auf der wiederhergestellten Installation die bisherigen Berichte und einen neuen Besuch geprüft hast.

**Ab 0.0.3 den bisherigen Zähler übernehmen**

1. Lass den Betreiber die [integrierte Besucheranalyse](installation.md#optionale-besucheranalyse) auf dem wiederhergestellten System einschalten. Im Docker-Beispiel heißt das neue Volume `recovered`.
2. Öffne die Besucheransicht der betreffenden Website und wähle **Beheben**. Prüfe die Domain und wähle **Zähler übernehmen**. Du brauchst die Berechtigung, die Messung dieser Website zu verwalten.
3. Crawl Foundry prüft die gespeicherte Website-ID und Domain in Umami. Falls das fehlschlägt, lass die Quelle verbunden und prüfe den vorhandenen Zähler. Es wird kein neuer angelegt.
4. Ersetze das alte Skript auf deiner Website durch den neu angezeigten Code. Behalte die [Einwilligung](connect.md#skript-und-einwilligung-einrichten) bei. Prüfe die bisherigen Berichte und einen neuen Besuch nach Zustimmung.

Nach `resume` sind öffentliche Crawls, Suchvorschläge und Marktdaten aus. Bei einer regulären eigenen Installation schaltest du die gewünschten Funktionen in dieser Reihenfolge ein. Überspringe, was du nicht brauchst.

**Docker-Vorabversion 0.0.2.** Warte vor dem Ändern der Datenquellen, bis die [automatische Sicherung](installation.md#sichern-und-aktualisieren) abgeschlossen ist. Nach der Wiederherstellung startet sie auch dann, wenn du gerade eine manuelle Kopie geprüft hast. Führe die passenden Befehle einzeln aus und prüfe das Ergebnis nach jedem Schritt.

`providers` ersetzt alle optionalen Quellen. Gib weitere benötigte Quellen mit an und verbinde dein Konto für Marktdaten in der App erneut. Für Cloud oder Connect nutze das [passende Profil](providers.md). Direkte Vorschläge senden schon beim Tippen den Suchbegriff, das Land und die Sprache an Google. Prüfe den Schalter unter **Einstellungen → Betreiber → System**.

**Aus dem Quellcode oder mit dem signierten Paket**

```sh
dir="$HOME/crawl/recovered"
node dist/cf.mjs crawler --home "$dir" --enable
printf '{"external":true}' | node dist/cf.mjs providers --home "$dir"
node dist/cf.mjs autocomplete --home "$dir" --direct google-web
node dist/cf.mjs status --home "$dir"
```

**Mit dem Docker-Installer**

Verwende dasselbe `IMAGE` und dasselbe Zielvolume wie bei `resume`. Für Marktdaten setze `PROVIDER_FILE` auf den Pfad zu einer privaten JSON-Datei mit allen gewünschten Quellen. Für eine eigene Installation nur mit deinem Marktdatenkonto genügt `{"external":true}`.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" crawler --name recovered --enable
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" providers --name recovered < "$PROVIDER_FILE"
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" autocomplete --name recovered --direct google-web
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name recovered
```

Bei der Wiederherstellung verfallen ausstehende Codes. Bestätige Connect erneut oder richte deinen Mailserver ein. Fordere dann einen neuen Code an. Kommst du nicht mehr ins Konto, folge der [Anleitung für dein Konto](account.md).

Richte nach `resume` deinen Mailserver neu ein und bestätige die Empfänger geplanter Berichte erneut. Das gilt auch für SMTP ohne Passwort. Die Wiederherstellung entfernt die alte Verbindung und die Empfängerlisten der Zeitpläne. Sie schließt ausstehende Nachrichten als fehlgeschlagen ab. Prüfe vor einem erneuten Versand die Versandbelege der Quelle. Manche Nachrichten können nach der Sicherung bereits zugestellt worden sein.

Eine Sicherung enthält nie die Schlüssel der GitHub-App. Hat die Quelle GitHub genutzt, [richte es](repository-read.md#github-auf-deiner-installation-einrichten) auf der wiederhergestellten Installation neu ein, verbinde die Websites neu und lösche die alte App bei GitHub.

Alle Zeitpläne, etwa für Audits, Rankings, Backlinks und Berichte, sind nach einer Wiederherstellung pausiert. Es wird nichts von allein gekauft. Wer einen Zeitplan bearbeiten darf, schaltet ihn wieder ein und führt ihn ab dann. Kostenpflichtige Zeitpläne brauchen zusätzlich ein Ausgaberecht. Durften Programme gekaufte Daten nutzen, [setze den Haken dafür neu](providers.md#verbundene-programme).

## Unterschiedliche Inhaber oder mehrere Organisationen

Vor der Stilllegung prüft `--from` für jede gesicherte Organisation, ob das lokale Konto des aktuellen Inhabers im Archiv vorhanden ist. Hat sich ein Inhaber erst später registriert, starte die ursprüngliche Installation und erstelle eine neue Sicherung. Auch bei einer ausdrücklich abgelehnten Stilllegung wegen geänderter Rollen lässt sich die Quelle neu starten. Wurde die Übergabe unterbrochen, wiederhole `resume` mit derselben Quelle und demselben Ziel. Lasse die Sperrdatei bestehen.

Gehört die Organisation einer anderen Person, lasse bei `resume` die Angabe `--organization` weg. Dadurch wird nur das Betreiberkonto freigegeben. Bestätige jede weitere Organisation einzeln mit der E-Mail-Adresse des aktuellen Inhabers. Mit `reset` lässt sich nur das Passwort eines bereits zur Anmeldung freigegebenen Kontos ändern. Bewahre die private Datei `recovery-roles.json` und ihren Prüfschlüssel `secrets/recovery-roles` in der wiederhergestellten Installation auf. Die CLI prüft beide Dateien vor jeder weiteren Freigabe.

Wähle den Befehl für deine Installation. Setze `OWNER_EMAIL` auf die aktuelle E-Mail-Adresse des Inhabers und `OWNER_PASSWORD_FILE` auf den Pfad zu einer privaten Datei mit dem neuen Passwort in einer Zeile.

Verwende `--new-password` und die private Eingabedatei nur bei der ersten Freigabe eines Kontos mit noch gesperrtem Passwort. Lasse beides bei einem bereits freigegebenen Konto weg. Das Passwort bleibt dann erhalten und die Person meldet sich neu an. Fehlende Konten, unklare Besitzverhältnisse und Organisationen mit aktiven Mitgliedern lassen sich auf diesem Weg nicht zuordnen.

**Aus dem Quellcode oder mit dem signierten Paket**

```sh
node dist/cf.mjs recover-organization --home "$HOME/crawl/recovered" --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

**Mit dem Docker-Installer**

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" recover-organization --name recovered --email "$OWNER_EMAIL" --organization "$ORG_ID" --reconciled --new-password < "$OWNER_PASSWORD_FILE"
```

## Alte Docker-Ressourcen nach der Übergabe freigeben

Warte, bis `resume --from` erfolgreich war, und prüfe die wiederhergestellte Installation. Die Quelle schreibt `retired` bereits vor Abschluss der Übergabe. Vergleiche beide Dateien `instance.json` mit `restored.json` im Ziel. Dort müssen `source` und `target` den beiden unterschiedlichen IDs entsprechen. In der Quelle muss `retired` die Ziel-ID enthalten und im Ziel muss `approved` mit der aktuellen `epoch` übereinstimmen.

Setze auf dem ursprünglichen Docker-Host `OLD_ID` auf die Quell-ID. Prüfe, dass alle angezeigten Container zur Quelle gehören und beendet sind. Brich bei laufenden Diensten oder unklarer Zuordnung ab.

```sh
docker container ls --all --no-trunc --filter "label=com.docker.compose.project=$OLD_ID" --format '{{.ID}} {{.Names}} {{.State}}'
docker network ls --no-trunc --filter "label=com.docker.compose.project=$OLD_ID"
```

Behalte alte Container, solange du ihre Protokolle brauchst. Um ein leeres Netz freizugeben, setze `NET_ID` auf seine vollständige ID. Prüfe mit `docker network inspect "$NET_ID"`, dass es keine Endpunkte hat, das Projektlabel der Quelle trägt und sein Name aus `OLD_ID`, `_` und dem Label `com.docker.compose.network` besteht. Gib nur dieses Netz mit `docker network rm "$NET_ID"` frei. Einen beendeten Container samt Protokollen kannst du mit `docker container rm "$CONTAINER_ID"` über seine geprüfte vollständige ID entfernen. Bewahre Volumes, Installationsverzeichnisse und Sperrdateien auf. Erzwinge keine Entfernung und verwende kein globales `prune`.

## Quelle vollständig verloren

Lasse die Installation in Quarantäne, bis die alte Quelle sicher stillgelegt und alle Außenwirkungen anhand unabhängiger Unterlagen geklärt sind. Eine leere Auftragsliste beweist nichts über die Zeit nach der Sicherung. Prüfe auch den Zeitraum vor dem ersten bekannten Auftrag. Wiederhole keinen unklaren Versand.

Ersetze bei `resume` die Option `--from DIR` durch `--source-lost --verified-operator ACCOUNT_ID`. Ergänze für jede bei `resume` oder `recover-organization` gewählte Organisation `--verified-owner ORGANIZATION_ID:ACCOUNT_ID`. Verwende jeweils eine eigene Bestätigung mit `--recovery-review DATEI` und `--reconciled`.

Gleiche die geprüften IDs mit den archivierten Konten ab. Lasse unbestätigte Konten und Organisationen gesperrt. Bewahre jede private UTF-8-JSON-Datei (Modus 0600) mit den zugrunde liegenden Nachweisen außerhalb der Installation auf.

Fehlt bei einer noch ausstehenden Freigabe `fingerprint` in `restored.json`, stelle das Archiv mit einem aktuellen kompatiblen Controller in einem neuen Verzeichnis wieder her. Prüfe bei einer bereits freigegebenen älteren Installation das Originalarchiv unabhängig, bevor du weitere Organisationen freigibst.

- `id` ist eine neue UUID je Freigabe. Übernimm `source`, `target`, `epoch` und `at` als `backupAt` aus `restored.json`. Prüfe den SHA-256-Wert des Originalarchivs und trage ihn als `archiveSha256` ein. Aktuelle Controller vergleichen ihn mit `fingerprint`.
- `from`, `through` und `reviewedAt` sind ganze UTC-Millisekunden seit 1970. Beginne vor dem Sicherungszeitpunkt und prüfe mindestens bis zum Start der aktuellen Quarantäne, für eine weitere Organisation bis nach `resume`. Bestätige erst danach.
- `operator` ist die unabhängig geprüfte Konto-ID. Für die ausgewählte Organisation gib `organization` und `owner` als Organisations- und Inhaber-ID an. Ohne Organisationsfreigabe stehen beide auf `null`.
- `rolesAndRevocations`, `callsAndReceipts`, `paymentsAndReservations`, `approvalsAndPublications` und `erasures` enthalten jeweils den SHA-256-Wert des geprüften Nachweises als 64 kleine Hexadezimalzeichen. Dokumentiere auch belegte Zeiträume ohne Aktivität.
- `erasureReceiptsSha256` enthält zusätzlich in jeder neuen Bestätigung den SHA-256-Wert der vollständigen Löschbelegliste für diese Wiederherstellung. `erasures` bleibt der Hash des unabhängigen Nachweises.
- Setze `sourceRetired` und `reconciled` nur nach abgeschlossener Prüfung auf `true`. Der Controller prüft die Zuordnung und den Zeitraum. Für Herkunft und Vollständigkeit der Unterlagen ist der Betreiber verantwortlich.

### Löschbelege für die verlorene Quelle

Prüfe für die gesamte Installation, welche Löschungen seit dem Sicherungsstand bis zur endgültigen Stilllegung der Quelle nachzuholen sind. Sichere die vollständige Liste unabhängig vom Ziel. Jede Zeile enthält genau einen Beleg aus 64 kleinen Hexadezimalzeichen und endet mit LF, auch die letzte. Verwende keine Leerzeichen, Leerzeilen, BOM oder CR. Sortiere die Zeilen nach ASCII und entferne Duplikate. Die Grenze liegt bei 16.384 verschiedenen Belegen (1.064.960 Byte). Bei einer Überschreitung bleibt das Ziel gesperrt. Teile die Liste nicht auf mehrere Freigaben auf.

Erstelle aus den geprüften Belegzeilen unter Linux eine private Datei und übernimm die ersten 64 Hexadezimalzeichen der Ausgabe als `erasureReceiptsSha256`.

```sh
umask 077
LC_ALL=C sort -u receipts.txt > receipts.lf && sha256sum receipts.lf
```

Bei nachgewiesen leerer Liste ist die Datei null Byte lang. Trage ausdrücklich `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` ein. Fehlen die Nachweise, bleibt das Ziel gesperrt.

Gib bei `resume` einmal `--receipt-file receipts.lf` (Modus 0600) oder je Beleg `--receipt HASH` an. Kombiniere beide Formen nicht. Bei leerer Liste kannst du die Datei weglassen. Einzelne Werte ergänzen beim Wiederholen die für diese Epoche gespeicherten Belege aus `erasure-replay.json`. Eine Datei muss immer vollständig sein. Bei vollständigem lokalem Bestand sind keine erneuten Argumente nötig. Der geprüfte Hash bleibt bei Wiederholungen und jeder späteren Organisationsfreigabe gleich. Die Datenbank verarbeitet alle Gruppen zusammen mit der Freigabe in einer Transaktion. Bereits erfasste Belege zählen auch dann, wenn keine Daten mehr zu löschen sind.

Bereits freigegebene ältere Installationen behalten ihre Freigabe. Prüfe für weitere Organisationen die ursprüngliche Liste erneut und gib ihren Hash in der neuen Bestätigung an. `recover-organization` prüft die Belege in der Datenbank ausschließlich lesend. Bei fehlenden Einträgen bleibt die Organisation gesperrt. Kläre die Abweichung vor einer erneuten Wiederherstellung.
