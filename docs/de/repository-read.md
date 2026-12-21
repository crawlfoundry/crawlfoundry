# Ausgewählte Dateien für eine Sandbox-Prüfung freigeben

Eine [GitHub-Verbindung](github-forge.md) allein gibt dem Agenten keinen Zugriff auf Quelltexte. Die [isolierte Prüfung](sandboxd.md) kann bei einer manuell gestarteten Aufgabe ausgewählte Dateien lesen. Dafür müssen die GitHub-Integration, der lokale Dateidienst und der isolierte Worker eingerichtet sein. Die Standardinstallation lässt den Zugriff aus.

## Statisches HTML vor dem kostenpflichtigen Modellaufruf prüfen

Im Eigenbetrieb kann der Betreiber mit Verwaltungsrechten im Arbeitsbereich diese Einzelprüfung für eine Aufgabe anfordern, die bereits einem aktiven Bearbeiter zugewiesen ist. Die VM liest jede ausgewählte `.htm`- oder `.html`-Datei. Jede Datei muss genau einen Canonical-Verweis in einem ausdrücklich gesetzten `<head>` enthalten. Das Ziel muss eine absolute HTTP- oder HTTPS-Adresse mit Host und ohne Zugangsdaten sein. Geprüft wird das statische HTML. Daraus lässt sich weder die Darstellung im Browser noch die Erreichbarkeit des Ziels oder die Indexierung ableiten.

1. Prüfe Dateien und Commit. Ersetze die Angaben im Beispiel durch die Daten deiner Verbindung. Sende die Anfrage in der angemeldeten Sitzung an `POST /api/v1/workspaces/:workspaceId/tasks/:packageId/start`. Beide Anfragen benötigen die Header `X-Crawl-Session` und `X-Crawl-Access`.

   ```json
   {
     "quote": true,
     "repositoryCheck": {
       "kind": "html_canonical",
       "repositoryId": 84,
       "revision": 1,
       "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
       "paths": ["web/index.html", "web/about.htm"]
     }
   }
   ```

2. Prüfe die zurückgegebene Auswahl, das Modell, die Preise, den Höchstbetrag in Eurocent und die Frist. Sende zur Bestätigung ein zweites JSON-Objekt an dieselbe Adresse. Lasse `quote` weg. Übernimm `maximumCents`, setze für `key` eine neue UUID ein und kopiere aus `direct` nur `proof` und `expiresAt` in das Objekt `direct`. Übernimm `repositoryCheck` samt Dateireihenfolge und ergänze **in diesem Objekt** `"confirmed": true`. Start und Lesefreigabe werden gemeinsam gespeichert. Eine zusätzliche Freigabe entfällt. Eine Wiederholung mit demselben Schlüssel verlängert die Freigabe nicht und startet keinen weiteren Lauf.
3. Für einen Widerruf verwende die zurückgegebene `wakeId` wie unten beschrieben. Mit `GET /api/v1/workspaces/:workspaceId/tasks/:packageId` rufst du die Aufgabe ab. Der Schritt `checked` zeigt `HTML canonical: pass`, wenn alle Dateien die Regel erfüllen. Bei `HTML canonical: fail` hat mindestens eine Datei die Prüfung nicht bestanden. Im Feld `result` steht die Empfehlung des Modells.

Die VM-Prüfung ist kostenlos. Erst ein gültiger Befund erlaubt einen Modellaufruf über das Konto des Betreibers innerhalb des bestätigten Budgets. Das Modell sieht nur Regel und Befund. Fehlt eine Datei oder die VM, wird die Freigabe vor dem Versand widerrufen oder läuft sie ab, bleibt der Modellaufruf aus. Maßgeblich ist die frühere Frist aus Angebot und fünfminütiger Lesefreigabe. Ein Widerruf nach dem Versand verhindert die Veröffentlichung. Bestätigte Kosten zählen weiterhin. Bei Antwortverlust prüfe die Aufgabe und verwende denselben Schlüssel. Kläre offene Abrechnungen vor einem neuen Start. Nach einer Wiederherstellung sind ein neues Angebot und eine neue Freigabe erforderlich.

## Optionaler Lesezugriff nach einem gewöhnlichen Start

Ein Start ohne `repositoryCheck` kann ohne Dateizugriff weiterlaufen. Auch eine nachträgliche Freigabe verpflichtet den Agenten nicht zum Lesen.

1. Als berechtigtes Mitglied mit Verwaltungsrechten die Aufgabe mit **Jetzt starten** anfordern. Die Aufgabe muss einem aktiven Bearbeiter zugewiesen sein. Für den Lauf gelten die üblichen Kosten- und Budgetprüfungen.
2. Inhalt und Commit prüfen. Nur die Person, die diesen Start angefordert hat, kann den Lesezugriff in einer angemeldeten Sitzung zusätzlich bestätigen. Die Freigabe gilt fünf Minuten ab Bestätigung, für eine Laufgeneration und höchstens einen Abruf. Eine Wiederholung verlängert sie nicht.
3. Bei Bedarf die Freigabe als verwaltungsberechtigtes Mitglied desselben Arbeitsbereichs widerrufen. Der Dienst verwirft auch Ergebnisse eines noch laufenden Abrufs. Der Worker prüft die Berechtigung vor und nach dem Zugriff, während der Ausführung alle 500 ms und vor Rückgabe des Ergebnisses.

Die [Sitzungsroute](../../apps/server/src/routes/repository-read.ts) verwendet `POST /api/v1/workspaces/:workspaceId/tasks/:packageId/repository-read` mit `X-Crawl-Session` und `X-Crawl-Access`. Zum Bestätigen gehören `action=grant`, `confirmed=true`, die `wakeId` aus dem Start, `repositoryId`, die Verbindungsrevision `revision`, der vollständige Commit-Hash `commit` und die geordnete Liste `paths` in den JSON-Body. Zum Widerrufen genügen `action=revoke` und `wakeId`. Die Antwort enthält Status, Start-ID und bei Freigabe die Ablaufzeit als UTC-Unixzeit in Millisekunden. Beide Aktionen lösen weder einen neuen Lauf noch eine Buchung aus.

## Dateiauswahl

Die [Dateiregeln](../../packages/contracts/src/repository-source.ts) erlauben bis zu 16 reguläre UTF-8-Textdateien mit je 16 KiB und insgesamt 64 KiB. Pfade beginnen am Repository-Stamm. Bei konfiguriertem Unterverzeichnis `web` ist etwa `web/src/header.ts` zulässig. Keine Verzeichnisse, Platzhalter, versteckten Dateien, ausführbaren Dateien oder symbolischen Links angeben. Vor der Bestätigung jede Datei auf Geheimnisse und vertrauliche Daten prüfen. Der automatische Filter erkennt nur bekannte Muster.

Der lokale Dienst prüft die [Freigabe](../../packages/database/migrations/repository_read.sql) anhand der aktiven Laufgeneration, der Zuständigkeit, der Zugriffsrechte und der exakten Verbindung. Der GitHub-Adapter vergleicht den Stand des Basisbranches vor und nach dem Abruf mit dem freigegebenen Commit. Bei einem Wechsel entfällt die Übertragung. Der Gast bekommt die Dateien schreibgeschützt unter `/source`. Zugangsdaten und interne Freigabeschlüssel bleiben außerhalb des Gastes.

Mit `node --test tests/db/repository-read.test.ts` lässt sich die Freigabe in einer temporären PostgreSQL-Instanz mit simuliertem Dateiabruf prüfen. Ein Livezugriff auf GitHub und der Start einer VM sind gesondert abzunehmen.

## Lokale Installation vorab prüfen

Führe auf dem eigenen Linux-x64-Prüfhost im Verzeichnis des passenden Pakets `node cf.mjs repository-check --home /srv/crawlfoundry` aus. Der Befehl akzeptiert keine Startfreigabe. App und normale Worker müssen laufen, der isolierte Agent muss gestoppt sein. Verwende den lokalen System-Docker-Socket ohne `DOCKER_HOST` oder `DOCKER_CONTEXT`. Bei einer signierten Installation müssen `CF_RELEASE_EVIDENCE` und `CF_RELEASE_PUBLIC_KEY` auf die passenden Nachweise und den unabhängig bezogenen öffentlichen Schlüssel zeigen.

Die Prüfung vergleicht Paketvorlagen, Release, laufende Images und isolierte Schlüssel. Sie liest in einer schreibgeschützten PostgreSQL-Transaktion den Installationsstand, die Migrationsprüfsummen und Rollenrechte. Sie prüft außerdem das zusammengeführte Compose-Profil, die leeren Socketverzeichnisse, Eigentümer und Modus der Broker-Datei sowie das leere Netz `<Installations-ID>-github-egress`. Der [Sandbox-Dienst](sandboxd.md) muss mit der passenden systemd-Unit und KVM laufen. Der Verbindungsversuch zum lokalen Socket sendet keinen Auftrag.

Bei Erfolg gibt der Befehl `status: checked` und `started: false` aus. `source: signed` bestätigt den geprüften Signaturnachweis. `source: local` kennzeichnet einen lokalen Build. Bei einem Fehler zuerst die genannte Voraussetzung korrigieren und die Prüfung wiederholen. Sie ändert keine Installationsdateien und startet weder Dienste noch Gäste oder kostenpflichtige Aufträge. GitHub-Berechtigungen, tatsächliche Firewallregeln und der Start eines Gastes sind gesondert zu prüfen.

## Dateidienst im Linux-Prüflabor

### Profil starten und zurücknehmen

Verwende einen eigenen Linux-x64-Prüfhost mit KVM, systemd und lokalem Docker. Installiere die geprüfte [Sandbox-Unit](sandboxd.md) und richte den [isolierten Agenten](agent-key.md) bis einschließlich Datenbankzugang ein. App und normale Worker müssen laufen, der Agent muss gestoppt sein. Nutze eine HTTPS-Domain auf Port 443 und dieselben Paketnachweise wie bei der Vorprüfung.

Lege die Konfiguration der [GitHub-Testanwendung](github-runtime.md) passend zu Ursprung und Epoche in `$dir/secrets/github-app` ab. Verwende eine reguläre Datei mit UID 10001 und Modus 0400. Beschränke die Anbindung auf Lesezugriff. Richte das leere lokale Bridge-Netz `<Installations-ID>-github-egress` ein und beschränke ausgehende Verbindungen an der Firewall. Der Controller prüft Netztyp und Belegung. Die Filterregeln musst du gesondert prüfen.

Prüfe vor der Bestätigung Aufgaben, Zeitpläne und Budgets. Der Start ersetzt den App-Container kurzzeitig. Freigegebene Agentenaufträge können Modellkosten auslösen.

```sh
dir=/srv/crawlfoundry
node dist/cf.mjs repository-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
```

Der Controller bereitet die Socket-Verzeichnisse und den Sandbox-Dienst vor. Danach startet er den GitHub-Dienst, die App und den Agenten in dieser Reihenfolge. Die Dateifreigabe pro Auftrag bleibt erforderlich. Ein erfolgreicher Start bestätigt weder einen externen Dateizugriff noch eine Modellantwort.

Lass Aufträge vor einem Update oder einer Sicherungswiederherstellung abschließen. Führe `node dist/cf.mjs repository-stop --home "$dir"` aus. Damit kehrt eine zuvor laufende App zum Standardprofil zurück. Falls die Rücknahme unterbrochen wurde, wiederhole den Befehl. Bei unklarer Zuordnung die Installation mit `stop` anhalten und die Eigentümer prüfen. Verändere das Sitzungsjournal und die Sockets nicht von Hand. Ein Gesamtstopp startet keine App. Nach einem Neustart bleibt das Profil aus, bis du es wieder bestätigst.

### Manuelle Prüfung der Komponenten

Ergänze das isolierte [Agentenprofil](../../deploy/sandbox/agent-lab.yaml) um die [Vorlage für den Dateizugang](../../deploy/sandbox/repository-lab.yaml). Lege auf einem eigenen Laborhost das Verzeichnis `/run/cf-repository` leer mit UID/GID 1000 und Modus 0700 an. Nur der App-Container kann darin schreiben. Der Agent erhält dieselbe Einbindung schreibgeschützt. Richte für die [GitHub-Testanwendung](github-runtime.md) mit einem eigenen Test-Repository ein getrenntes Ausgangsnetz ein. Erlaube über eine externe Firewall nur die benötigten GitHub- und Prüfziele. Trage erst danach den Netzwerknamen unter `CF_GITHUB_EGRESS_NETWORK` ein. Die normale Installation hat keinen solchen Zugang.

`CF_REPOSITORY_SOCKET=1` aktiviert den [Dateidienst](../../packages/core/src/repository-socket.ts) in App und isoliertem Worker. Die App erstellt `worker.sock` mit Modus 0600. Jede Verbindung überträgt genau eine kurzlebige Freigabe und höchstens eine Antwort. Die Datenbank prüft die Freigabe auch während des Abrufs. Bei einem Fehler schließt der Dienst die Verbindung ohne Dateiinhalte. Es gibt keinen TCP-Port. Bleibt nach einem harten Abbruch ein Socket zurück, beide Dienste anhalten und Eigentümer sowie inaktive Gegenstelle vor einer Bereinigung prüfen. Niemals einen belegten Socket ersetzen.

Der Integrationstest verwendet unter Windows eine lokale Named Pipe. Er prüft zwei gleichzeitig eintreffende Leseversuche mit derselben Freigabe. Genau einer erhält die erlaubten Dateien. Die Linux-Rechte und das Netzwerk erfordern eine eigene Abnahme mit der Laborvorlage.
