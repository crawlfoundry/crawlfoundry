# Offline-Prüfungen in einer Firecracker-VM

[ADR 0012](../adr/0012-action-center-execution.md) bleibt ein Entwurf.
Die normale Installation aktiviert weder den isolierten Dienst noch einen
Repository-Zugriff oder eine kostenpflichtige VM. Der hier beschriebene Weg
ist für ein getrenntes, ausdrücklich freigegebenes Linux-Prüflabor bestimmt.

## Berechtigungen

Der isolierte Agenten-Worker kann dem Bearbeiter einer manuell gestarteten
Aufgabe `sandbox_python` anbieten. [PostgreSQL](../../packages/database/migrations/agent_direct_sandbox.sql)
prüft Zuständigkeit, Rolle, Umgebung, Zuweisung, Briefversion, Generation,
Laufzeit und Kostendeckung vor dem Angebot, vor dem Versand, während der Ausführung alle
500 ms und vor der Ergebnisübergabe. Bei Widerruf schließt der Worker die
Verbindung. Jeder Lauf kann eine VM starten. Die VM kann nichts einkaufen.

Im Eigenbetrieb bestätigt der Betreiber Modell, Aufgabe und Kostenobergrenze
für jeden Lauf. Der Agent sieht in der Aufgabenliste nur die freigegebene
Aufgabe. Er kann weder eine neue Aufgabe anlegen noch einen anderen Agenten
starten. Die Planung endet mit der Zuweisung. Der Bearbeiter braucht
ein neues Angebot und eine eigene Freigabe. Gibt er die Aufgabe zurück,
endet auch sein Lauf. Der Stratege startet erst nach erneuter Freigabe.
Budgetreservierung und Abrechnung bleiben aktiv. Das Wegwerfprofil für
Guthabentests verlangt eine passende Reservierung im Kassenbuch. Der
Cloud-Dienst hat keinen Zugang zu diesem Labor.

Nur der separate [Host-Dienst](../../deploy/sandbox/controller.ts) hat Zugriff auf
die lokale Docker-API. Er besitzt Root-Rechte. Der isolierte Worker sieht nur
sein schreibgeschützt eingehängtes Socket-Verzeichnis für GID 1000. Kein weiterer
Prozess oder Container darf darauf zugreifen. Jeder Einmalcontainer erhält ein
eigenes Verzeichnis mit Modus 0700. Der [Dienst im Container](../../apps/worker/src/sandboxd/main.ts)
akzeptiert genau einen Auftrag mit der für diesen Container festgelegten Prüfsumme.
Weder Docker-Socket noch Host-Befehle, Modellschlüssel oder frei gewählte
VM-Parameter gelangen in den Gast. Die vsock-Nachricht enthält Version 1,
bis zu 16 KiB Python-Quelltext und bei Freigabe die ausgewählten Texte.
Niemals Geheimnisse einsetzen. Die Rückgabe ist Fremdtext. Die Werkzeugdiagnose
enthält weder Quelltext noch Ausgabe.

## Lesender Zugriff auf Quelltexte

Der optionale [Lesezugang](repository-read.md) bindet die Freigabe an Organisation, Website, Aufgabe,
Laufgeneration, Repository, Revision, Commit, geordnete Pfadauswahl, Freigabe-ID
und Ablaufzeit. Der Worker prüft diese Angaben vor und nach dem Abruf, alle
500 ms und vor der Ergebnisübergabe. Bei Änderungen verwirft er die Ausgabe.
Das Modell wählt keine Pfade aus. Zulässig sind höchstens 16 [reguläre Textdateien](../../packages/contracts/src/repository-source.ts)
mit je 16 KiB und insgesamt 64 KiB. Der Gast legt sie als Eigentum von root mit
Modus 0444 unter `/source` an. Bei Erfolg liefert eine Prüfung nur `pass` oder
`fail`. Eine einfache Berechnung ohne Quellverzeichnis belegt keine
Repository-Prüfung. Der Filter erkennt bekannte Muster für Zugangsdaten.
Vor der Freigabe jede Datei auch auf vertrauliche Inhalte prüfen.

## Wegwerflabor unter Linux x86-64

1. In einem leeren Offline-Verzeichnis die geprüften Dateien `firecracker`,
   `vmlinux` und das geprüfte seccomp-Profil des Containers `seccomp.json`
   bereitstellen. Das [x86-64-Laborprofil](../../deploy/sandbox/container.seccomp)
   vorab prüfen und unter diesem Namen kopieren. Es beschränkt Sockets auf
   AF_UNIX und sperrt neue Namespaces. Der unkomprimierte Kernel braucht virtio-mmio, virtio-vsock,
   initramfs, ELF- und Skriptunterstützung. Unter `root/` nur reguläre Dateien
   für CPython 3 unter `usr/bin/python3`, die Standardbibliothek, den dynamischen
   Linker, alle Abhängigkeiten und `libseccomp.so.2` ablegen. Verweise zuvor in
   einer vertrauenswürdigen Umgebung auflösen. Nie das Host-Dateisystem kopieren.
2. Die separat geprüfte Datei `artifacts.json` enthält unter `firecracker`,
   `vmlinux` und `seccomp` die jeweiligen SHA-256-Werte in kleinen Hexadezimalzeichen.
   Der vierte Schlüssel `guest` ordnet jedem exakten Pfad relativ zu `root/`
   dessen Prüfsumme zu. Aus dem Projektverzeichnis mit den festgelegten Werkzeugen
   `node deploy/sandbox/build.ts EINGABE GEPRUEFTE_LOCK_SHA256 NEUE_AUSGABE`
   ausführen. Die [Offline-Erzeugung](../../deploy/sandbox/build.ts) prüft
   die Bytes, ergänzt das [Gastprogramm](../../apps/worker/src/sandboxd/guest/init.py),
   schreibt ein stabiles newc-Archiv und bündelt beide Dienste. Die Manifeste
   zweier frischer Durchläufe vergleichen. Gleiche Prüfsummen belegen keinen VM-Start.
3. Nur im genehmigten Labor die geprüfte Ausgabe unter `/opt/cf-sandbox`
   schreibgeschützt im Eigentum von root bereitstellen. Das genaue Node-Abbild aus
   [images.json](../../deploy/templates/images.json) muss schon lokal vorhanden
   sein. Die festgelegte Node-Version unter `/usr/local/bin/node` und die
   [systemd-Unit](../../deploy/sandbox/cf-sandboxd.service) installieren.
   Erforderlich sind KVM 10:232 mit eigener Gerätegruppe, die lokale Docker-API
   v1.47 und private cgroup-v2-Namensräume. Das [feste Profil](../../deploy/sandbox/engine.ts)
   hat kein Netzwerk, leere Capability-Sätze, no-new-privileges, eine
   schreibgeschützte Wurzel und temporären Arbeitsspeicher. Es läuft als
   1000:1000 mit höchstens 64 Tasks, zwei CPUs und 1536 MiB. Start und Stopp
   auf dem isolierten Host mit `systemctl start cf-sandboxd` und
   `systemctl stop cf-sandboxd`.
4. Für die vertrauenswürdige Gegenstelle (1000:1000) nur `/run/cf-sandboxd/control`
   schreibgeschützt unter `/run/cf-sandboxd` einhängen. Die
   [Offline-Prüfungen](../../tests/release/sandbox.ts) mit der passenden Quellversion
   und den festgelegten Abhängigkeiten ausführen. Die Gegenstelle braucht
   weder Netzwerk noch Docker-Socket, Zugangsdaten oder Anwendungsdaten.

   ```sh
   CF_SANDBOX_LAB=1 node tests/release/sandbox.ts all
   CF_SANDBOX_LAB=1 node tests/release/sandbox.ts disconnect
   ```

   `all` prüft zwölf Fälle mit Berechnung, Socket-Sperre, Prozess-, Speicher-,
   CPU- und Zeitgrenzen, binärer und zu langer Ausgabe, schreibgeschützten
   Dateien, eingeschränkten Ergebnissen und Wiederholung. Der zweite Test trennt
   die Verbindung zwölfmal während der Bereitstellung. Vor dem Dienststopp
   muss jeder angenommene Lauf einen Eintrag behalten. Die beiden Befehle
   dürfen auf dem Host keine Treffer liefern. Die Löschung nach Trennung im
   laufenden Betrieb, erzwungenem Abbruch und Host-Neustart erneut prüfen.

   ```sh
   docker ps -aq --filter label=org.crawlfoundry.offline-v1
   find /run/cf-sandboxd -name 'cf-offline-*'
   ```

5. Für den kompletten Agentenweg die separate [Worker-Anmeldung](agent-key.md)
   mit den Rechten aus [agent-role.sql](../../deploy/agent-role.sql) einrichten.
   Bestehende isolierte Rollen brauchen die zusätzliche Berechtigung für
   `jobs.authorize_agent_sandbox(uuid,integer)`. Die [Laborvorlage](../../deploy/sandbox/agent-lab.yaml)
   setzt `CF_AGENT_SANDBOX=firecracker` ausschließlich am isolierten Linux-Worker.
   Simulierte Modelle und eine Wegwerfdatenbank verwenden. Fehlen Laufzeit,
   Gegenstelle, Prüfsummen oder KVM, bleibt die Ausführung gesperrt.

   Für den [Integrationstest](../../tests/db/agent-direct-sandbox.test.ts)
   die festgelegten Linux-Testabhängigkeiten für PostgreSQL sowie
   Schreibzugriff auf `/tmp` und `.agent-work/staging` bereitstellen.
   Im Quellverzeichnis der Gegenstelle ausführen.

   ```sh
   CF_AGENT_KEY_MODE=isolated CF_AGENT_SANDBOX=firecracker CF_SANDBOX_LAB=1 \
     node --test tests/db/agent-direct-sandbox.test.ts
   ```

   Im gesamten Test muss genau ein neuer VM-Eintrag entstehen. Nach dem
   Beispielaudit und der manuellen Zuweisung zählt der Bearbeiter die Seiten
   ohne Canonical-Link. Es folgen Widerruf durch eine geänderte Anweisung und Rückgabe.
   Der Test arbeitet mit lokalen Rollen, simulierten Modellantworten und einem
   Testschlüssel. Er prüft Ablehnung, doppelte Bestätigung, Budgetabrechnung und
   ausbleibende Guthabenbuchungen. Ohne Laborvariable ist auch der Gast simuliert.

Die VM hat zwei vCPUs, 1 GiB RAM, keine Platte und keine Netzwerkkarte.
Im Gast gelten UID/GID 65534, eine Positivliste für Systemaufrufe, 128 MiB
Adressraum, ein Prozess, drei CPU-Sekunden, fünf Sekunden Laufzeit und 8 KiB
Ausgabe. Der Dienst erlaubt 15 Sekunden für Start und Ausführung und maximal
60 Sekunden für den Container. Der Worker begrenzt auf 20 Sekunden innerhalb
der verbleibenden Laufzeit.

Der Host lässt zwei Aufträge gleichzeitig zu. Vor der Bereitstellung schreibt
er Lauf-ID und Prüfsumme atomar unter `/var/lib/cf-sandboxd`. Diese Einträge
bei Updates und Neustarts erhalten. Auch eine neue Generation desselben Laufs
darf keine zweite VM starten. Die Löschung prüft Container-ID, Name und Label
gegen den Eintrag. Unklare Zuständigkeit erfordert manuelle Prüfung. Bei
fehlgeschlagener Löschung bleibt die Ausgabe gesperrt. Start und Stopp gleichen
Reste ab. Niemals einen Eintrag zur Wiederholung eines unklaren Vorgangs löschen.

## Start und Stopp unter systemd prüfen

Controller und Unit aus derselben Version installieren. Nach einem Austausch
der Unit auf dem Laborhost `systemctl daemon-reload` ausführen. Beim Start
prüft `ExecStartPost` den Hauptprozess, Eigentümer und Rechte des Sockets und
eine lokale Verbindung. Dabei entsteht kein Auftrag. Ein verwaister Socket
genügt nicht. Fehlt KVM, endet der Hauptprozess mit Status 69. Nach einem
Absturz `systemctl status cf-sandboxd` und das Ergebnis der Bereinigung prüfen.
Der Dienst bleibt bis zum manuellen Start gestoppt. Die Einträge erhalten
und vor dem Start offene Bereinigungsfehler klären.

Der [Abbruchtest](../../tests/release/sandbox-systemd.sh) stoppt gezielt den
Dienst und beendet jeweils einen Wegwerftreiber und den Controller hart.
Nur in einem eigenen Offline-Labor mit ausschließlich lokaler
Loopback-Schnittstelle ausführen. Es braucht einen leeren Docker-Daemon,
das festgelegte Node-Abbild, KVM, systemd als PID 1 und den installierten,
gestoppten Dienst `cf-sandboxd`. Auf dem Buildrechner die Gegenstelle
in ein neues Ausgabeverzeichnis bündeln.

```sh
corepack pnpm exec esbuild tests/release/sandbox.ts --bundle --platform=node \
  --format=esm --target=node24 --outfile=NEUE_AUSGABE/probe.mjs
```

Nur `probe.mjs` und `tests/release/sandbox-systemd.sh` in ein eigenes
Testverzeichnis übertragen. Die Prüfsummen vergleichen und dort als root
ausführen.

```sh
CF_SANDBOX_SYSTEMD_LAB=1 sh sandbox-systemd.sh
```

Bei Treiberverlust, Stopp, Neustart und Controller-Absturz dürfen weder der
unterbrochene Auftrag noch seine Wiederholung ein Ergebnis liefern. Jede neue
Berechnung muss gelingen. Der Test hinterlässt acht neue Einträge und stoppt
den Controller. Prüfen, dass weder VM-Container noch Worker-Socket verbleiben.

## Selbsttest ohne KVM

Auf dem Buildrechner im Quellverzeichnis `node tests/release/sandbox-no-kvm.ts NEUE_AUSGABE`
ausführen. Nur die vier erzeugten Dateien mit ihren verifizierten Prüfsummen
in einen leeren, offline gestarteten Linux-x86-64-Wegwerfgast übertragen.
Er braucht Node 24, einen leeren lokalen Docker-Daemon mit cgroup v2 und
das in [images.json](../../deploy/templates/images.json) festgelegte Node-Abbild.
Keine Netzwerkkarte, Host-Freigaben, Portweiterleitungen, Schlüssel, KVM oder
VM-Artefakte einbinden. Im Gast als root aus dem Ausgabeverzeichnis ausführen.

```sh
CF_SANDBOX_NO_KVM_LAB=1 sh sandbox-no-kvm.sh
```

Der [Test](../../tests/release/sandbox-no-kvm.sh) startet den echten Controller gegen
die lokale Docker-API und separat den Treiber als PID 1 im gesperrten Container
mit dem Standard-seccomp-Profil. Beide müssen ohne KVM mit Status 69 abbrechen.
Der Treiber prüft zuvor Netzwerk, Rechte und cgroups. Ein zu weit freigegebenes
Verzeichnis führt schon vorher zu Status 1. Kein Dienst darf einen Socket
veröffentlichen oder einen Container zurücklassen. Den Gast danach verwerfen.
Dies belegt weder einen Firecracker-Start noch das vorgesehene VM-seccomp-Profil.

## Eigenbetrieb mit eigener Testinstallation

Für das vollständige Leseprofil mit App, GitHub-Dienst und Agent gibt es einen [gemeinsamen Start und Stopp](repository-read.md#profil-starten-und-zurücknehmen). Die folgenden Befehle dienen der getrennten Komponentenprüfung. Verwende nur einen Startweg pro Installation.

Die Plattformumgebung `crawlfoundry` läuft bei dieser Installation auf dem
eigenen Linux-Server. Die Aufgabeneinstellung `own_server` bezeichnet einen
externen Agenten mit gesonderter MCP-Freigabe. Sie startet diesen Worker nicht.
Ohne KVM bleiben die isolierten Prüfungen aus. Der in ADR 0012 beschriebene
gVisor-Betrieb ist nicht freigegeben.

Nur im dedizierten Labor mit den Voraussetzungen oben arbeiten. Eine frische
[Installation](betrieb.md) im Modus `selfhost` und die
[isolierte Rolle](agent-key.md) bis einschließlich Datenbankzugang einrichten.
Die App und die regulären Worker müssen laufen. Die Rolle `cf_agent` braucht
auch `jobs.authorize_repository_read(uuid,integer)`. Den normalen Befehl
`agent-start` hier auslassen. Er lädt keine Laborvorlage.
Die ausführbare Datei aus der geprüften, zur Installation passenden Quellversion
mit vorhandenem `dist` auf dem Laborhost erstellen. Sie ist an dieses Verzeichnis
und den SHA-256-Wert des Release-Manifests gebunden. Die Installation und alle
Laborverzeichnisse müssen vor fremden Schreibzugriffen geschützt sein.

```sh
dir="$HOME/crawl/instance"
lab="$HOME/crawl/cf-lab.mjs"
node deploy/sandbox/build.ts --lab "$lab"
```

Der [Laborbefehl](../../deploy/sandbox/lab.ts) läuft lokal mit Zugriff auf das
geschützte Socket-Verzeichnis und den lokalen Docker-Daemon. Allein der Start
des Agenten kann bereits vorhandene Aufträge und Kosten auslösen. Vorab
Zeitpläne, Budgets, Modellzugang und das getrennte Testsystem prüfen.
Keine Produktionsgeheimnisse verwenden. Genau eine Startart wählen.

- Für reine Berechnungen `CF_SANDBOX_HOST=isolated-lab node "$lab" start --home "$dir" --confirm` ausführen.
- Für eine eigene, ausschließlich lesbare [GitHub-Testanwendung](github-runtime.md)
  nur ein geprüftes Test-Repository mit `access: "read"` zulassen.
  Unter `$dir/secrets/github-app` die reguläre Datei schreibgeschützt für
  UID 10001 mit Modus 0400 ablegen. Das separate leere Verzeichnis
  `/run/cf-github` mit Eigentümer 10001:10001 und Modus 0750 anlegen.
  Das [Socket-Verzeichnis](repository-read.md) und ein leeres externes
  Bridge-Netz mit dem unten ermittelten Namen vorab bereitstellen. Die
  externe Firewall muss alle Ausgangswege einschließlich weiterer App-Netze
  auf die genehmigten Ziele begrenzen. Der Befehl kann diese Regeln nicht prüfen.
  Er startet die App mit der [Lesevorlage](../../deploy/sandbox/repository-lab.yaml)
  neu. Nur der separate GitHub-Dienst erhält Zugangsdaten und ausgehenden Zugriff auf GitHub.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
CF_GITHUB_EGRESS_NETWORK="$project-github-egress" CF_SANDBOX_HOST=isolated-lab \
  node "$lab" repository --home "$dir" --confirm
```

Erst dann die Verbindung autorisieren und die [Dateien einzeln freigeben](repository-read.md).
Nach Auftragsende vor jeder Aktualisierung, Dienstabschaltung oder Wiederherstellung
`CF_SANDBOX_HOST=isolated-lab node "$lab" stop --home "$dir" --confirm` ausführen.
Dies stoppt Agent und GitHub-Dienst und stellt die normale App-Konfiguration wieder her.
Danach den Host-Dienst stoppen. Bei einem Abbruch den Zustand von App, Agent,
Netzen und Sockets prüfen. Bei unklarer Rückkehr die Laborinstallation mit
`node dist/cf.mjs stop --home "$dir"` stilllegen.

## Offene Freigaben

Im Offline-Labor lief Firecracker 1.19.0 mit Linux 6.18.65 und CPython 3.11
über verschachteltes KVM unter WSL2. Geprüft wurden ein echter Worker-Auftrag,
Verbindungsabbrüche und der Neustart nach erzwungenem Dienstabbruch. Modell
und Website waren simuliert. In einem eigenen PID-Namensraum lief die
Unit unter systemd 252 mit eigenem Docker-Dienst in einem minimalen
Testsystem. Geprüft wurden auch der Ausfall des Firecracker-Prozesses,
Docker-Stopp, fehlendes KVM und ein verwaister Socket. Vor Freigabe
Herkunft der Abbilder und seccomp-Filter unabhängig prüfen. Auf der
Zielhardware Systemstart, Gerätetrennung, Lastgrenzen und Löschung nach
Hostverlust nachweisen.
Unklare Belege bis zum Abgleich halten. Komplette
Builds, beschreibbare Checkouts und Artefaktausfuhr sind getrennte Aufgaben.
Vorschau und Veröffentlichung brauchen eigene Freigaben.
