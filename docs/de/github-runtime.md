# GitHub App im Eigenbetrieb aktivieren

Für den isolierten Lesezugriff im Linux-Prüflabor verwende nach der Einrichtung das [Repository-Profil](repository-read.md#profil-starten-und-zurücknehmen). Es beschränkt die Anbindung auf lesende Aufträge.

Der [Serverstart](../../apps/server/src/github-runtime.ts) lässt die Integration standardmäßig ausgeschaltet. Worker und isolierte Ausführungsumgebungen erhalten keine GitHub-Zugangsdaten oder App-Konfiguration. Der Betreiber stellt die GitHub App, die Netzwerkregeln und bei Bedarf die unabhängige Deployment-Prüfung bereit. Beim Start sendet der Server keine Anfrage an GitHub.

## Anwendung einrichten

1. Die [Voraussetzungen des Adapters](github-forge.md) erfüllen. Für die Installation genau ein Repository auswählen und nur die benötigten Rechte gewähren. Vor Schreibzugriffen den Zielzweig schützen, aktuelle Prüfungen und einen aktuellen Basisstand verlangen sowie Ausnahmen und direkte Pushes ausschließen. Prüfen, welche Automatisierungen ein neuer Zweig auslöst. Für OAuth die genaue Rückkehradresse der öffentlichen Anwendung eintragen, etwa `https://app.example/api/v1/github/callback`. Anmeldung und Rückkehr an denselben Prozess leiten. Offene Freigaben verfallen nach zehn Minuten oder beim Neustart.
2. Diese JSON-Datei nur im GitHub-Dienst unter `/run/secrets/github-app` einbinden. Die reguläre Datei bis 128 KiB gehört UID 10001 und benötigt Modus `0400` und einen schreibgeschützten Mount. Keine Verknüpfungen verwenden. Die numerische App-ID und die Benutzer-ID des Bots getrennt angeben. Die aktuelle Installationsepoche und einen privaten RSA-Schlüssel der App mit mindestens 2048 Bit einsetzen. PEM-Zeilenumbrüche für JSON maskieren. Vertrauliche Werte im Geheimnisspeicher aufbewahren und aus Quellcode, Protokollen und Images fernhalten.

```json
{
  "origin": "https://app.example",
  "epoch": "<CF_EPOCH>",
  "appId": 78,
  "botId": 79,
  "clientId": "<client ID>",
  "clientSecret": "<OAuth secret>",
  "privateKey": "<RSA PEM>",
  "repositories": [
    {
      "connection": {
        "organizationId": "<UUID>",
        "workspaceId": "<UUID>",
        "installationId": 23,
        "repositoryId": 45,
        "owner": "demo",
        "repo": "site",
        "root": "web",
        "baseBranch": "main",
        "access": "merge"
      },
      "previewOrigin": "https://preview.example",
      "productionOrigin": "https://site.example"
    }
  ],
  "relay": {
    "origin": "https://relay.example",
    "token": "<32 random bytes in lowercase hex>",
    "publicKey": "<relay Ed25519 SPKI PEM>"
  }
}
```

3. Pro Workspace ist genau ein Eintrag zulässig. Eine Installation gehört zu einer Organisation. Der Server vergleicht vor der Autorisierung und bei jedem Zugriff alle Felder einschließlich Berechtigung und Stammverzeichnis. Die Revision kommt aus der Datenbank. Für `read` und `pull_request` können beide Website-Origins entfallen. Ohne `merge` entfällt auch `relay`. Vor `merge` die unabhängige Prüfung unten einrichten. Alle Origins müssen verschieden und über öffentliches HTTPS erreichbar sein. Port, Pfad und abschließenden Schrägstrich weglassen. Die Live-Origin muss zur Workspace-Domain gehören.
4. Zuerst den [GitHub-Dienst](../../apps/server/src/github-broker-main.ts) in einem eigenen Linux-Container aus dem App-Image mit `node src/github.mjs` starten. UID/GID 10001 und ein schreibgeschütztes Dateisystem verwenden. Keine zusätzlichen Systemrechte, Datenbankzugänge, Signaturschlüssel des Anwendungsservers oder gemeinsamen Prozessnamensräume bereitstellen. `CF_ORIGIN` und `CF_EPOCH` auf die Werte der Installation setzen. Auf beiden Diensten `CF_GITHUB_APP=1` aktivieren. Für den optionalen [Quarantäne-Import](github-quarantine.md) nur am GitHub-Dienst `CF_GITHUB_QUARANTINE=1` setzen und die Eingaben einbinden.
5. Dem GitHub-Dienst das leere Verzeichnis `/run/cf-github` mit Eigentümer 10001:10001 und Modus 0750 bereitstellen. Der Anwendungsserver läuft unter einer anderen UID mit Zusatzgruppe 10001 und erhält denselben Pfad schreibgeschützt. Dort liegt nur `broker.sock` (0660). Verwaiste Sockets nach einem Absturz erst nach Prüfung von Eigentümer und Inaktivität entfernen. Keine Worker an diesen Socket anschließen. Den Anwendungsserver starten und [interaktiv autorisieren](repository-publication.md). Für [freigegebene Lesezugriffe](repository-read.md) beschränkt die [Laborvorlage](../../deploy/sandbox/repository-lab.yaml) den Dienst auf lesende Verbindungen, OAuth, Versions- und Dateiabruf. Der isolierte Agent erhält ausschließlich den separaten Dateidienst-Socket. Zur Stilllegung beide Dienste stoppen, Schalter und Einbindungen entfernen, Zugangsdaten widerrufen und die reguläre Anwendung neu starten.

Der Anwendungsserver verarbeitet Sitzung, Autorisierungscode und PKCE-Nachweis. Der GitHub-Dienst tauscht den Code ein und prüft die Installation. Zugriffstoken und private GitHub-Schlüssel bleiben dort. Der Dienst prüft jede Verbindung gegen seine eigene Freigabeliste und akzeptiert nur festgelegte Operationen. Für Datenbankrechte und fachliche Freigaben muss der GitHub-Dienst weiterhin der Anwendung vertrauen. Bei einer kompromittierten Anwendung bleiben Aktionen innerhalb des erlaubten Umfangs möglich. Deshalb minimale Installationsrechte und unabhängigen Schutz im Repository beibehalten. Jeder Schreibschritt benötigt eine neue Bestätigung. Bei Verbindungsverlust nach möglichem Versand zuerst rein lesend abgleichen.

Direkten GitHub- und Relay-Zugriff aus Anwendung und Workern sperren. Ausgehende Verbindungen des GitHub-Dienstes auf `api.github.com`, den genauen OAuth-Token-Endpunkt auf `github.com` und das konfigurierte Relay beschränken. TLS verwendet den ursprünglichen Hostnamen und eine geprüfte öffentliche Adresse. Weiterleitungen, gemischte DNS-Antworten mit privaten Adressen und komprimierte Antworten scheitern. Autorisierung, Codes, Rückkehrparameter und Nachrichteninhalte aus Proxy-Protokollen ausschließen. Alle Serverreplikate benötigen dieselbe Epoche und dasselbe Signaturgeheimnis. OAuth und Freigabe verwenden getrennte Ableitungen aus dem Verbindungsschlüssel des Servers.

## Unabhängige Prüfung für das Zusammenführen einrichten

Das [Relay-Modul](../../apps/server/src/github-runtime-relay.ts) exportiert einen Fetch-Handler und startet keinen Netzwerkdienst. Mit der vorgesehenen Node-Version und den Projektabhängigkeiten separat betreiben. Von Anwendung, Agent, Website und Build-System trennen. Nur `POST /v1/check-deployment` auf der konfigurierten HTTPS-Origin annehmen. Absender, Anfragerate und Parallelität begrenzen. Höchstens 64 KiB und 30 Sekunden pro Anfrage erlauben. Ausgehende Verbindungen auf die freigegebenen Website-Origins beschränken.

```js
import { createDeploymentRelay } from './apps/server/src/github-runtime-relay.ts'

const handle = createDeploymentRelay(relayConfig)
// Geprüfte HTTPS-Anfragen an handle übergeben und die Antwort unverändert zurückgeben.
```

In einer separaten geschützten `relayConfig` nur `origin`, `token`, `privateKey` und `repositories` hinterlegen. Relay-Origin und zufälliges Token müssen zur Serverkonfiguration passen. Den privaten Ed25519-Schlüssel des Relays als PKCS#8-PEM laden. Jeden genehmigten Eintrag mit `merge` unabhängig wie oben konfigurieren. Neben den beiden Origins `edgePublicKey` ergänzen, den öffentlichen Ed25519-Schlüssel des Hostings als SPKI-PEM. Keine Zugangsdaten der Anwendung übernehmen. Die Uhren dürfen höchstens fünf Sekunden auseinanderliegen.

Das Hosting benötigt einen eigenen privaten Ed25519-Schlüssel. Das aktuelle GitHub-Deployment für `Preview` oder `Production` an der festgelegten Origin ausliefern und genau diese als Deployment-URL melden. Die vertrauenswürdige Hosting-Schicht muss das Deployment kennen, das die Antwort erzeugt hat. Übermittelte Identitätsangaben ignorieren und von der Website gesetzte Nachweise entfernen. Bei Relay-Abrufen die tatsächlich ausgelieferten unkomprimierten Bytes vor dem Versand signieren. Aus den Anfrage-Headern kommt ausschließlich die einmalige Prüfnummer.

```js
import { signDeploymentPage } from './apps/server/src/github-runtime-relay.ts'

const signature = signDeploymentPage(hostKey, {
  nonce: request.headers.get('x-crawl-foundry-challenge'),
  purpose: deployed.purpose,
  url: deployed.absolutePageUrl,
  head: deployed.commitSha,
  deploymentId: deployed.githubDeploymentId,
  body: responseBytes,
})
responseHeaders.set('x-crawl-foundry-deployment', signature)
```

Für `hostKey` ein privates Node-`KeyObject` einsetzen. Dazu die kanonische absolute URL der ausgelieferten Seite, `preview` oder `production`, den 40-stelligen Commit-Hash in Kleinbuchstaben und die numerische GitHub-Deployment-ID übergeben. Signierte Antworten nicht zwischenspeichern. Repository-Code darf keinen Zugriff auf die Schlüssel haben. Fehlen verlässliche Deployment-Metadaten, bleibt das Zusammenführen deaktiviert.

Das Relay ruft alle betroffenen Pfade anonym ab. Jede Antwort muss HTTP 200 und HTML in UTF-8 liefern. Es gelten höchstens 1 MiB pro Seite und 8 MiB insgesamt. Ein bis 50 verschiedene öffentliche Seitenpfade ohne Parameter und Fragment sind zulässig. Pro Seite den Pfad oder die absolute Live-URL und einen nicht leeren Wert für `after` angeben. Nach NFC-Normalisierung und Vereinheitlichung von Leerraum muss dieser einem eindeutigen Titel, einer Meta-Beschreibung oder H1 entsprechen. Doppelte Felder, ein unverändert vorhandener `before`-Wert, automatische Weiterleitungen und fehlende Nachweise verhindern die Bestätigung. Geprüft wird statisches HTML. Für Skriptausführung und andere Änderungen entsteht hier kein automatischer Nachweis.

Das Relay signiert den Hash der genauen Anfrage, die Uhrzeit und die beobachteten Seiten-Hashes. Die Anfrage bindet Mandant, Workspace, Verbindungsrevision, Paket, Vorschlag, Deployment, Seitenreihenfolge und eine frische Prüfnummer. Der GitHub-Dienst vergleicht die erwarteten Texte. `node --test tests/fast/github-runtime.test.ts` prüft den Ablauf lokal mit temporären Schlüsseln und simulierten Antworten. Echte GitHub- und Hosting-Verbindungen bleiben ungeprüft.
