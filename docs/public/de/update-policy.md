# Signierte Updates

## Stabiler Kanal

Führe die Befehle als Betreiber auf dem Installationsrechner aus. Standardmäßig läuft keine Hintergrundabfrage. Bewahre das bisherige Paket, seine Nachweise und den Wiederherstellungsschlüssel auf. Beschaffe den öffentlichen Ed25519-Schlüssel unabhängig vom Downloadserver. Wähle ein HTTPS-Verzeichnis, etwa `https://github.com/OWNER/REPOSITORY/releases/latest/download` oder einen eigenen Spiegel. Der Betreiber sieht deine IP. Die Abfrage übermittelt keine Installations-, Versions- oder Workspace-Kennung.

```sh
site="$HOME/crawl/instance"
controller="$PWD/dist/cf.mjs"
channel="https://updates.example/stable"
export CF_RELEASE_PUBLIC_KEY="$HOME/crawl/keys/release.pem"
node "$controller" check-channel --home "$site" --source "$channel"
```

Ersetze Beispielpfade und Adresse. Der installierte Controller prüft `stable.json`, `stable.sig` und das darin genannte Archiv. Er kontrolliert Folgenummer, Ablauf, Größe, Prüfsumme sowie Paket- und Image-Signaturen. Die Kennung des zuletzt akzeptierten Verzeichnisses speichert er in `stable-state.json`, geprüfte Versionen unter `updates/VERSION` in der Installation. Halte diese Dateien privat. Prüfe die signierten Hinweise in deiner Sprache, Kompatibilität, Ausfallzeit, letzte Sicherung und letzte Testwiederherstellung. Die Prüfung startet den neuen Controller nie.

## Manuelle Installation

Fahre nur bei `status: available` fort. Ersetze 17 durch die geprüfte `sequence`. Reserviere eine neue Sicherungsdatei in einem privaten Verzeichnis außerhalb der Installation. Ergänze bei einem eigenen Wiederherstellungsschlüssel `--key DATEI`. Pausiere Agentenaufträge vor der Wartung und lass sie abschließen.

```sh
sequence=17
archives="$HOME/crawl/archives"
mkdir -p -m 700 "$archives"
archive="$archives/previous-$sequence.cfb"
node "$controller" apply-channel --home "$site" --source "$channel" \
  --sequence "$sequence" --confirm --archive "$archive"
```

Die Installation prüft Angebot und lokalen Zustand erneut. Bei einem geänderten Angebot ist eine neue Prüfung nötig. Der geprüfte Controller besorgt die Images mit den signierten Digests, hält die Verarbeitung an und stellt vor der Migration eine neue verschlüsselte Sicherung in Quarantäne wieder her. Verwende danach den ausgegebenen `controller` für weitere Befehle und bewahre den Pfad `evidence` auf. Prüfe `status` und die Website, bevor du optionale [Agenten](agent-key.md) wieder startest.

## Getrennte Freigaben

Für reine Benachrichtigungen plane den folgenden Befehl auf dem Server ein. Leite seine Ausgabe an deine Überwachung weiter. Ein neues verfügbares Angebot erscheint einmal in der Ausgabe und in `last-update-notice.json` in der Installation. Der Controller versendet keine E-Mail. Fehler bleiben sichtbar.

```sh
node "$controller" check-channel --home "$site" --source "$channel" --notify
```

Jeder Lauf mit `--notify` aktualisiert auch die private Betreiberdiagnose, selbst wenn das Angebot schon ausgegeben wurde. Die Vorschau gilt bis zum Ablauf des signierten Verzeichnisses, höchstens 24 Stunden. Scheitert die Prüfung, ersetzt ein unbekannter Status das Angebot. Ist der Betreiberdienst nicht erreichbar, kann die letzte Prüfung bis zum Ablauf sichtbar bleiben. Prüfe ihren Zeitpunkt und wiederhole den Befehl. Ältere Installationen behalten die Benachrichtigung auf dem Server. Die App fragt den Kanal nie ab und installiert kein Update.

Prüfe vor unbeaufsichtigten Installationen Wiederherstellung und Abbrüche hinter deinem Proxy. Plane einen eigenen Aufruf ausschließlich während der Wartung. Wähle `patch` nur für Sicherheits- und Fehlerkorrekturen oder `feature` nur für kompatible Funktionsupdates. Für beide Freigaben richte getrennte Termine ein. Die erwartete Ausfallzeit muss ins verbleibende UTC-Zeitfenster passen. Übergib beim ersten Lauf den installierten signierten Vorgänger. Danach verwendet der Controller das passende gespeicherte Paket. Vermeide parallele Sicherungen oder Wartungen.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch CF_UPDATE_WINDOW_UTC=03:00-04:00 \
node "$controller" apply-channel --home "$site" --source "$channel" --automatic \
  --archive "$archives/pre-update-$(date -u +%Y%m%dT%H%M%SZ).cfb"
```

Ohne diese Freigaben bleiben die Zeitpläne deaktiviert. Exitcode 0 steht für `current`, `available` oder `installed`. Code 2 bedeutet eine gesperrte oder unklare Prüfung oder eine verschobene Ausführung. Lies den Hinweis unter `next`. Code 1 bedeutet einen Fehler. Halte dann die Automatik an und benachrichtige den Betreiber. Fehlende Nachweise, Änderungen an Schema oder PostgreSQL-Image, manuelle Schritte und eine ungeprüfte Sicherung schließen die Automatik aus. Der Controller gleicht auch die laufenden Container mit den erwarteten Images ab. Bei laufendem Agentendienst verschiebt er die automatische Wartung, da der Neustart eine Freigabe erfordert.

### Vor dem Anhalten der Dienste

Für geplante Aufrufe von `check-channel` oder `apply-channel` darf der ursprüngliche Befehl bei kompatiblen Updates bestehen bleiben, wenn der aufgerufene Controller die Übergabe unterstützt. Nach einem Update prüft er das installierte Paket anhand der beim erfolgreichen Start gespeicherten Prüfsumme, des öffentlichen Schlüssels, der Konfiguration und der Migrationsfolge. Die installierte Version übernimmt den Aufruf unter derselben Sperre. Bewahre `installed-bundle` und die installierte Version unter `updates/` auf. Fehlt der Nachweis oder ändern sich Schema oder Controllerprotokoll, halte den Zeitplan an, prüfe die Wiederherstellung und wechsle zum geprüften installierten Controller. Verwende für jeden Lauf einen neuen Archivpfad.

Verwende den Controller der installierten Version. Automatische Updates prüfen laufende Images und den Zustand der Dienste vor und nach den Image-Downloads. Unmittelbar vor Wartungsbeginn muss der signierte Index noch gültig sein und die erwartete Ausfallzeit ins übrige UTC-Fenster passen. Fehlt dem Zielcontroller diese letzte Prüfung, ist das Fenster abgelaufen oder fällt ein aktiver Dienst aus, wird das Update vor der Arbeitspause und Sicherung verschoben. Geladene Images können im lokalen Speicher bleiben.

## Offline und Wiederherstellung

Übertrage offline alle drei Dateien zusammen und lade die signierten Image-Digests vorab. Verwende bei beiden Befehlen das lokale Verzeichnis als `--source` zusammen mit `--offline`. Rücknahmen erkennst du erst beim nächsten Import. Bestätige einen Schlüsselwechsel unabhängig. Übergib dann bei `check-channel` mit `--trust-key HEX --confirm` den SHA-256-Fingerabdruck des neuen öffentlichen Schlüssels im DER-Format SubjectPublicKeyInfo. Die Folgenummer muss weiter steigen.

Scheitert vor der Migration die Testwiederherstellung, startet die bisherige Version wieder. Ab Migrationsbeginn gibt es keine automatische Rückkehr. Bleibt `update.json` bestehen, stoppe die Automatik und prüfe `after.version`, `phase` sowie `path`. Setze mit demselben geprüften Controller, Archiv und Wiederherstellungsschlüssel fort. Ersetze Beispielversion und Archivpfad. Bei automatischen Updates bleibt die Phase auf `start`, wenn ein aktivierter Dienst ausfällt oder ein falsches Image läuft. Behebe den Fehler und setze das Update ausdrücklich fort. Der Controller wiederholt Start und Prüfung. Die Migration bleibt abgeschlossen. Deaktivierte Profile werden übersprungen.

```sh
target="$site/updates/1.0.10"
CF_RELEASE_EVIDENCE="$target/evidence" \
node "$target/dist/cf.mjs" update --home "$site" --archive "$archive" --offline
```

Scheitert die Fortsetzung, behalte beide Pakete. Stoppe die Quelle, [stelle die geprüfte Sicherung mit dem passenden Paket in einem neuen Verzeichnis wieder her](recovery.md), gleiche Zugriffsänderungen und externe Vorgänge ab und setze gezielt fort. Spätere Änderungen können verloren gehen.

## Eigenbauten und Zwischenversionen

Bewahre das geprüfte Betreiberpaket jeder unterstützten Version zusammen mit den Versionsdateien auf. Erst nach der Prüfung erzeugt der Workflow `crawlfoundry-VERSION-operator.tar.gz`. Stelle es bei der Freigabe separat bereit. Das temporäre CI-Artefakt hat ein Ablaufdatum. Entpacke die passende Version in ein neues privates Verzeichnis. Prüfe, ob sie noch unterstützt wird. Bevor du den entpackten Controller startest, muss der installierte Controller das Paket mit deinem unabhängig bezogenen Schlüssel bestätigen.

Einen Eigenbau bringst du mit [neuerem Quellcode](installation.md#aus-dem-quellcode-aktualisieren) auf den aktuellen Stand. Für den Umstieg auf eine signierte Version brauchst du das signierte Betreiberpaket der installierten Version. Dieser Umstieg erfordert passende Quellkennungen aller drei lokalen Images, passende Datenbank-, Cache- und gegebenenfalls Proxy-Images sowie die exakte Migrationsfolge der Datenbank. Bewahre die lokalen Images und beide Pakete bis zur geprüften Wiederherstellung auf. Für abweichende Builds oder fehlende Nachweise brauchst du einen eigenen Migrationsplan.

```sh
export CF_PREDECESSOR_DIST="$HOME/crawl/installed/dist"
export CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed/evidence"
node "$controller" check-channel --home "$site" --source "$channel"
```

Bei `requiredVersion` brauchst du genau das genannte Betreiberpaket. Lass `stable-state.json` unverändert. Im Beispiel ist die Zwischenversion 1.0.10. Prüfe vor dem separaten Updatebefehl, ob die Vorschau die Kompatibilität bestätigt und welche Schritte erforderlich sind. Meldet die Vorschau eine frühere Zwischenversion, beginne damit. Nutze je Schritt einen neuen Sicherungspfad und wechsle nach jedem erfolgreichen Update zum passenden Controller.

```sh
next="$HOME/crawl/1.0.10"
CF_RELEASE_EVIDENCE="$next/evidence" \
node "$controller" check-update --home "$site" --package "$next/dist"
```

```sh
CF_RELEASE_EVIDENCE="$next/evidence" \
node "$next/dist/cf.mjs" update --home "$site" --archive "$archives/before-1.0.10.cfb"
```

Fahre erst nach einem erfolgreichen Update fort.

```sh
controller="$next/dist/cf.mjs"
export CF_PREDECESSOR_DIST="$next/dist"
export CF_PREDECESSOR_EVIDENCE="$next/evidence"
node "$controller" status --home "$site"
node "$controller" check-channel --home "$site" --source "$channel"
```

## Ein Paket vor der Installation prüfen

Verwende den bisherigen vertrauenswürdigen Controller. Entpacke das Zielpaket in ein eigenes privates Verzeichnis. `CF_RELEASE_PUBLIC_KEY` zeigt auf den unabhängig beschafften Schlüssel, `CF_RELEASE_EVIDENCE` auf die Nachweise der Zielversion und `NEW_DIST` auf deren Verzeichnis `dist`.

```sh
CF_PREDECESSOR_DIST="$PWD/dist" \
CF_PREDECESSOR_EVIDENCE="$HOME/crawl/installed-evidence" \
CF_UPDATE_POLICY=patch \
node dist/cf.mjs check-update --home "$HOME/crawl/instance" --package "$NEW_DIST"
```

Der Controller prüft lokale Dateien und fragt beim installierten Dienst den Datenbank- und Sicherungsstand ab. Er führt das Zielpaket nicht aus, lädt keine Images, erstellt keine Sicherung und startet kein Update. `compatible` umfasst den signierten Versionswechsel, das PostgreSQL-Image, die Basisdienste, den Speicherplatz, das Schema und offene Vorgänge. Bei `unknown` und `blocked` endet die Prüfung mit Code 2. Folge dem Hinweis unter `next` und prüfe erneut.

Für ein manuelles Update lässt du die Vorgängervariablen und die Freigabe weg. Mit ihnen muss zusätzlich `matchesPolicy: true` erscheinen. Der Standard `manual` gibt nichts automatisch frei. `patch` gilt für Korrekturen innerhalb derselben Nebenversion, `feature` für neue Funktionen einer höheren Nebenversion derselben Hauptversion. Ältere Pakete können `notesStatus: unknown` melden. Kläre dann Ausfallzeit und nötige Schritte selbst. Zurückgezogene Versionen erkennt diese lokale Prüfung nicht.
