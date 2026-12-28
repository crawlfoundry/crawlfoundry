# Linux release workload · Linux-Dauerlauf

## English

Use the [controller](../tools/release-soak.ts) on a dedicated, disposable Linux amd64 host approved for this load. It signs nothing. It pauses and resumes the worker for the first burst, sends 51,001 sample admissions, runs ten actual HTTPS crawls and restarts the worker ten times. Keep real accounts, billing, mail delivery, third-party providers, production networks and unrelated containers out of the lab. Authorize the hosts and network policy independently.

### Prepare the host

1. Build the [reviewed candidate](release.md#load-and-endurance). Preload the six pinned image references and a separate pinned renderer. Compare the fingerprint with the approved candidate. Keep the checkout and images fixed throughout the run.
2. Use the local Docker socket and cgroup v2. Place the Compose services `app`, `worker`, `postgres`, `valkey`, `browser`, `proxy` and `renderer` in one fresh top-level slice, for example `cfsoak.slice`. Set `cgroup_parent` on each lab service. Set the slice CPU quota to 400%, memory limit to 8 GiB and disable swap. Set `CF_AUDIT_JOBS=4` in the worker. Enable rendering on both app and worker. The observer runs outside the slice. It needs access to the Docker socket, cgroup and Docker log file metadata. Database probes use local peer authentication as postgres inside the database container and read-only transactions.
3. Bind the TLS proxy to 127.0.0.1 with the same host and container port. Trust its CA using `NODE_EXTRA_CA_CERTS` if needed. Use a disposable operator account with password login and full access to exactly two organizations and six websites. Both wallets must have price zero and price version 1. Disable compute billing. Keep schedules off.
4. For the queue, claim the installation with an organization and no domain to create the built-in sample. Provision a dedicated organization budget of exactly 51,000 jobs, period `lifetime`, with unused counters. In this disposable environment provision the installation and sample workspace for at least 1,000 pending jobs and the operator for at least 51,000 jobs per day. The normal setup limits are smaller. Provision these test quotas when preparing the lab. The controller does not change any limits. Use a fresh database for every run.
5. The second organization needs five distinct websites controlled by the operator. Add the domains in the app. Each must serve its reviewed, linked corpus over public HTTPS. The baseline uses exactly 10,000 reachable HTML pages. Each concurrent host uses exactly 5,000. Include the homepage in those totals. Do not mix in inaccessible or unrelated pages. A partial result, render fallback or missing page fails the run. Review the [fetch policy](public/public-https.md) and [renderer setup](public/renderer.md).
6. Outside the checkout, prepare a private JSON file, mode 0600, owned by the account running the observer. Replace the placeholders below. The project is the installation's Compose project ID. The operator must supply the actual approved build fingerprint independently.

```json
{
  "project": "<cf followed by 16 hexadecimal characters>",
  "origin": "https://localhost:3410",
  "group": "cfsoak.slice",
  "renderer": "<renderer repository pinned by sha256 digest>",
  "email": "<lab operator>",
  "password": "",
  "queue": {
    "organization": "<UUID>",
    "site": "<sample workspace UUID>",
    "budget": "<lifetime budget UUID>"
  },
  "websites": {
    "organization": "<other organization UUID>",
    "baseline": { "site": "<UUID>", "origin": "<approved HTTPS origin>" },
    "parallel": [
      { "site": "<UUID>", "origin": "<first HTTPS origin>" },
      { "site": "<UUID>", "origin": "<second HTTPS origin>" },
      { "site": "<UUID>", "origin": "<third HTTPS origin>" },
      { "site": "<UUID>", "origin": "<fourth HTTPS origin>" }
    ]
  }
}
```

### Run and reconnect

Set `LAB` to the directory prepared by `--lab`, `PRIVATE_CONFIG` to the private file and `RUN` to a new directory outside the checkout. Run under a persistent supervisor or terminal multiplexer with automatic restarts disabled. Keep both the controller and its recorder alive. The check signs in and reads the lab. Start also initiates the workload.

```sh
export CF_ISOLATED_INSTALL_TEST=yes
export CF_SOAK_BUILD="$APPROVED_FINGERPRINT"
node tools/release-soak.ts check "$LAB/build.json" "$PRIVATE_CONFIG"
node tools/release-soak.ts start "$LAB/build.json" "$PRIVATE_CONFIG" "$RUN"
```

Use a second terminal under the same account. Read the status and issue only the command for the current waiting phase. The observer keeps measuring every minute, including while waiting for the operator.

```sh
node tools/release-soak.ts status "$RUN"
```

- After the 1,000-job burst and 50,000 paced admissions, the controller confirms the rejected extra request. For `plain`, prepare the [file approval for 10,000 pages](public/public-https.md#check-5001-to-10000-pages-in-self-hosting) with at least nine hours left. Apply the matching profile and network to the isolated browser. Run `node tools/release-soak.ts resume "$RUN" plain`.
- At `rendered`, verify the file approval and remaining time again. Renew it if needed and update the browser profile. Run `node tools/release-soak.ts resume "$RUN" rendered`.
- At `parallel-plain`, switch the browser to the [ordinary site crawl profile](../deploy/templates/site-crawl.yaml). Replace only the browser container with the same pinned image, in the same cgroup. Keep the egress firewall in effect. Finish the profile change between samples whenever possible. Confirm that all four targets are ready and approved for both modes. Run `node tools/release-soak.ts resume "$RUN" parallel-plain`. Both rounds run automatically. Each requires four running operations throughout 400 scoped API reads. The ten hourly worker restarts follow when the system is idle.
- A disconnected terminal can reattach using `status`. For `interrupted`, inspect the lab and use `resume` with the exact current phase while the observer still runs. The driver retains confirmed IDs and the outstanding request key. Missed admission windows, lost overlap, a stopped observer or a gap over five minutes invalidate the run. Preserve the partial output, check the worker is unpaused and start afresh. Never combine files from two runs.

After at least 168 hours both the recorder and an independent file pass must agree. Require `complete` and review database and log growth, restarts and queue counters in the private `measurements.jsonl`. Log sizes measure current container log files. Check rotations separately. Keep the raw measurements private. Place the independently reviewed `checks.json` beside them and follow the [signing procedure](release.md#load-and-endurance). No test or accelerated run supplies release evidence.

## Deutsch

Der [Controller](../tools/release-soak.ts) braucht einen freigegebenen, isolierten Linux-amd64-Rechner ohne Produktionszugriff. Er pausiert kurz den Worker, sendet 51.001 Aufträge für die eingebaute Beispielseite, crawlt zehnmal über HTTPS und startet den Worker zehnmal neu. Echte Nutzer, Zahlungen, Mailversand, Anbieter und fremde Ziele bleiben ausgeschlossen. Der Lauf signiert und veröffentlicht nichts.

### Labor vorbereiten

- Den geprüften Build und die sechs über ihren Digest festgelegten Images aus [der Release-Vorbereitung](release.md#load-and-endurance) verwenden. Den Renderer separat über seinen Digest festlegen. Den Fingerabdruck unabhängig vergleichen.
- Die sieben oben genannten Compose-Dienste per `cgroup_parent` in einer eigenen obersten cgroup-v2-Slice mit vier CPU-Kernen, 8 GiB RAM und ohne Swap starten. Im Worker `CF_AUDIT_JOBS=4` setzen. App und Worker mit Rendering starten. Der Beobachter läuft außerhalb der Slice und braucht Zugriff auf den lokalen Docker-Socket, die cgroup und die Dateigrößen der Docker-Protokolle. Er liest PostgreSQL lokal im Container mit Peer-Anmeldung und schreibgeschützten Transaktionen.
- TLS auf 127.0.0.1 mit gleichem Port innen und außen einrichten. Die Labor-CA gegebenenfalls über `NODE_EXTRA_CA_CERTS` vertrauen. Ein eigenes Betreiberkonto mit Passwort und Vollzugriff auf genau zwei Organisationen und sechs Websites verwenden. Keine Zeitpläne. Auftragspreis jeweils null, Preisversion 1, Rechenabrechnung deaktiviert.
- Die erste Organisation bei der Ersteinrichtung ohne Domain anlegen. Für die eingebaute Beispielseite ein leeres Organisationsbudget für genau 51.000 Aufträge über die gesamte Laufzeit einrichten. Die Installation und diese Website müssen 1.000 wartende Aufträge zulassen, das Betreiberkonto mindestens 51.000 Aufträge täglich. Die Standardgrenzen sind niedriger. Diese Kontingente bei der Einrichtung des Wegwerflabors vorsehen. Der Controller ändert keine Grenzen.
- In der zweiten Organisation die fünf eigenen freigegebenen HTTPS-Domains anlegen. Für die Einzelprüfung genau 10.000 verlinkte HTML-Seiten, für die vier parallelen Websites jeweils genau 5.000 bereitstellen, jeweils einschließlich Startseite. [Netzgrenzen](public/de/public-https.md) und [Renderer](public/de/renderer.md) prüfen. Teilberichte und Ausweichantworten zählen nicht.
- Die JSON-Datei nach obigem Muster außerhalb des Projekts mit Modus 0600 für das Konto des Beobachters anlegen. Die Angaben ersetzen. `LAB` ist der Ausgabeordner von `--lab`, `PRIVATE_CONFIG` die private Datei, `RUN` ein neuer Ordner. Den freigegebenen Fingerabdruck in `APPROVED_FINGERPRINT` setzen.

### Durchführen und fortsetzen

Die obigen Befehle für `check` und `start` in einer dauerhaften Sitzung ohne automatischen Neustart ausführen. Die Vorprüfung meldet sich an und kontrolliert die Installation. Der Start beginnt die Last. Mit `node tools/release-soak.ts status "$RUN"` in einer zweiten Sitzung desselben Kontos den Fortschritt prüfen.

1. Bei `plain` die [Freigabe per Datei](public/de/public-https.md) für 10.000 Seiten mit mindestens neun Stunden Restlaufzeit einrichten. Profil und Netzvorgaben am isolierten Browser setzen. Mit `node tools/release-soak.ts resume "$RUN" plain` fortfahren.
2. Bei `rendered` erneut prüfen, bei Bedarf Freigabe und Profil erneuern und mit `node tools/release-soak.ts resume "$RUN" rendered` fortfahren.
3. Bei `parallel-plain` nur den Browser mit demselben Image und derselben Slice auf [normale Website-Crawls](../deploy/templates/site-crawl.yaml) umstellen. Den Netzschutz erhalten. Alle vier Ziele für beide Durchgänge prüfen. Mit `node tools/release-soak.ts resume "$RUN" parallel-plain` beide starten. Je Durchgang müssen vier Aufträge während 400 API-Abfragen laufen. Anschließend erfolgen zehn stündliche Worker-Neustarts im Leerlauf.
4. Bei einer getrennten Sitzung mit `status` wieder einsteigen. Bei `interrupted` die Ursache prüfen und mit `resume` und dem aktuellen Phasennamen fortsetzen. Der laufende Beobachter behält bestätigte Aufträge und offene Anfrageschlüssel. Bei verpassten Fristen, fehlender Überlappung, gestopptem Beobachter oder Messlücken über fünf Minuten die Teildatei aufbewahren, den Pausenzustand des Workers prüfen und in einem frischen Labor neu beginnen.

Frühestens nach 168 Stunden müssen Aufzeichnung und unabhängige Auswertung übereinstimmen. Bei `complete` die Entwicklung von Datenbank, Protokollgrößen und Warteschlange anhand von `measurements.jsonl` prüfen. Die Protokollgrößen erfassen die jeweils aktive Datei, Rotationen gesondert prüfen. Messdaten privat halten. Die separat bestätigte `checks.json` für die [Signaturvorbereitung](release.md#load-and-endurance) danebenlegen.
