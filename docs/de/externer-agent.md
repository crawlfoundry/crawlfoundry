# Eigene Modelle auf dem Rechner oder Server ausführen

[English](../external-agent.md) · [Architektur des Action Centers](../adr/0012-action-center-execution.md)

Der Client holt eine offene Aufgabe für die Website ab, lässt das eigene Modell eine Anleitung entwerfen und reicht diese zur Prüfung ein. Danach gibt er die Aufgabe zurück. Das Modell sieht die Domain und die Zusammenfassung des Auftrags einschließlich der Nutzeranweisungen. Es hat weder Werkzeuge noch Zugriff auf Shell oder Repository. Es kann keine Änderungen freigeben, veröffentlichen oder kaufen. Crawl Foundry berechnet für diesen Weg null Cent. Verwende nur ein selbst betriebenes Modell ohne nutzungsabhängige Gebühren. Die Kosten des eigenen Betriebs kann der Client nicht prüfen.

## Eine Website freigeben

1. Richte einen aktiven Strategen ein. Wähle für die Organisation **Eigener Rechner** (`own_computer`) oder **Eigener Server** (`own_server`). Das gilt für alle Agenten der Organisation. Der entsprechende Aufruf in einer berechtigten Sitzung ist `PUT /api/v1/organizations/{org}/agent-environment` mit dem gewählten `kind` und der aktuellen `revision`.
2. Nach der Auswahl stellt der Eigentümer über `POST /api/v1/workspaces/{workspace}/proposers` einen neuen Vorschlagsschlüssel aus. Dafür braucht er die interaktive Sitzung samt `X-Crawl-Session` und aktuellem `X-Crawl-Access`. Verwende wie unten eine neue UUID, die genaue Domain des Workspace und einen eigenen Clientnamen. Ein Leseschlüssel allein reicht nicht aus.
3. Bewahre das einmal angezeigte `token` nur auf dem gewählten Gerät auf. Es gilt höchstens eine Stunde. Die `grantId` dient zum Widerruf. Der Client braucht weder Browser-Cookie noch Server-, Datenbank- oder Worker-Zugang.

```json
{
  "requestId": "8606b218-6974-49e1-bb87-a8297280946f",
  "client": "office-agent",
  "domain": "garden.example",
  "confirmed": true
}
```

## Eine Aufgabe einem Agenten und Gerät zuweisen

Verwalter können in einer interaktiven Sitzung `POST /api/v1/workspaces/{workspace}/tasks/{package}/assignment` aufrufen. Verwende die aktuellen Werte der Aufgabe und eine neue UUID als `key`. Sende den ersten Nutzerhinweis direkt mit der Zuweisung. So kann kein anderer wartender Client die Aufgabe zwischen zwei Änderungen übernehmen.

```json
{
  "key": "00000000-0000-4000-8000-000000000001",
  "revision": 18,
  "briefVersion": 0,
  "environmentRevision": 2,
  "agentId": "7eb945bc-a7c8-4086-a7db-a6bb534e2ea7",
  "agentRevision": 1,
  "model": "local/writer",
  "grantId": "df7b356f-f318-4315-921d-98fbc7b89aaf",
  "text": "Entwirf einen neuen Titel für den Gartenratgeber."
}
```

- `GET /api/v1/workspaces/{workspace}/tasks/{package}` liefert `revision` und `briefVersion`. Vor dem ersten Auftrag gilt `briefVersion: 0`. Existiert bereits ein Ziel oder ein Nutzerhinweis, ist `text` optional.
- `GET /api/v1/organizations/{org}/agents` liefert `environment.revision` und die `revision` des gewählten aktiven Agenten. Übernimm sein festes Modell exakt. Bei automatischer Auswahl bestimmst du das lokale Modell für diese Aufgabe. Trage denselben Namen beim Client als `CF_AGENT_MODEL` ein.
- Wähle eine aktive `grantId` aus `GET /api/v1/workspaces/{workspace}/proposers`. Nur der zugehörige Schlüssel darf diese Version übernehmen. Die Zuweisung startet keinen Prozess. Ein bereits laufender Client im Modus `--watch` kann die Aufgabe sofort abholen.

Die Antwort enthält die neue `briefVersion` und den Status `assigned` oder `withdrawn`. Eine identische Wiederholung in derselben Sitzung ergibt `same`. Lade bei einem Konflikt (409) zuerst Aufgabe und Einstellungen erneut. Nach Änderungen an Auftrag, Agent oder Umgebung ist eine neue Zuweisung nötig.

Sende zum Widerruf an dieselbe Adresse nur einen neuen `key`, die drei aktuellen Versionsfelder, `"agentId": null` und `"model": null`. Das beendet eine laufende Übernahme oder zieht einen wartenden Vorschlag zurück. Der Standardstratege übernimmt die Aufgabe danach nicht. Eine erteilte Freigabe und bereits übertragene Daten lassen sich so nicht zurückholen. Widerrufe den Geräteschlüssel separat, um auch andere Aufgaben zu stoppen.

## Client vorbereiten

Lege vor dem Abholen beim zuständigen Agenten die genaue lokale Modellkennung fest. Wer die Agenten verwalten darf, kann die vollständigen Einstellungen samt aktueller Revision an `PATCH /api/v1/organizations/{org}/agents/{agentId}` senden. Für das Beispiel unten gehört `{"policy":"fixed","fixedModel":{"provider":"crawlfoundry","model":"local/chat:8b"}}` ins Feld `model`. Die Anbieterkennung bezeichnet hier das Clientprotokoll und gewährt keinen Plattformschlüssel. Bei automatischer Auswahl muss der aktuelle Auftrag ein Modell ausdrücklich zuweisen. Zielagent, Anbieter und Modell müssen mit einer festen Auswahl übereinstimmen. Persönliche Verbindungen sind ausgeschlossen.

`task_pull` und `task_claim` prüfen diese Bindung. Gib bei der manuellen Übernahme einer gebundenen Aufgabe exakt `provider` und `model` an. Ändert sich der Agent, die Zuweisung, der Auftrag oder die Umgebung, verfällt eine ausstehende Antwort. Gib die Aufgabe zurück und prüfe den neuen Stand. Der automatische Client meldet vor der Anfrage einmalig `local.inference`.

Starte im installierten Projekt `node tools/package-external-agent.mjs`. Kopiere den Inhalt von `apps/external-agent/dist` auf das Gerät. Zum Start der gebündelten `main.mjs` genügt Node 24.

Verwende ein lizenziertes Modell an einem eigenen Endpunkt mit anderer Herkunftsadresse als MCP. Die Antwort muss im obersten Feld `model` exakt die angeforderte Kennung enthalten. Bei einer fehlenden oder abweichenden Kennung reicht der Client keinen Vorschlag ein. Er sperrt außerdem bekannte gehostete Modelldienste. Übergib niemals Aboschlüssel, Anmeldedaten einer Hersteller-CLI, Browsercookies oder geteilte Dienstschlüssel. Der Server prüft die gemeldete Zuweisung. Welches Modell auf dem fremden Gerät tatsächlich läuft, wer den Endpunkt betreibt und welche Lizenz gilt, kann er technisch nicht nachweisen.

Übergib `CF_AGENT_KEY` aus dem lokalen Geheimnisspeicher. Falls der Modellserver ein eigenes Bearer-Token verlangt, übergib es getrennt als `CF_AGENT_MODEL_TOKEN`. Halte beide Schlüssel aus Befehlsargumenten, Images und dem Repository heraus. Setze die übrigen Prozessvariablen mit den zurückgegebenen Werten `resource`, `client` und `workspaceId`. Bestätige erst nach Prüfung beider Ziele und der Website mit `CF_AGENT_CONSENT`.

```dotenv
CF_AGENT_MCP=https://crawl.example/mcp
CF_AGENT_CLIENT=office-agent
CF_AGENT_WORKSPACE=692680a7-6bd7-41aa-b9d8-38d4c814045e
CF_AGENT_DOMAIN=garden.example
CF_AGENT_ENVIRONMENT=own_computer
CF_AGENT_MODEL=local/chat:8b
CF_AGENT_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions
CF_AGENT_CONSENT=self-hosted-inference-and-proposals
```

Der Modellname darf bis zu 100 Zeichen haben. Er beginnt mit einem Buchstaben oder einer Ziffer und darf zusätzlich `.`, `_`, `:`, `/` und `-` enthalten. Der Modellserver muss OpenAI-kompatible Chat Completions mit `messages`, `model`, `max_tokens` und `stream: false` unterstützen. Außer auf Loopback ist HTTPS Pflicht. URLs mit Zugangsdaten, Abfrageparametern oder Fragmenten sowie Weiterleitungen sind gesperrt.

Unterstützt der Modellserver strukturierte Antworten, setze `CF_AGENT_MODEL_FORMAT=json_schema`. Dann schickt der Client das Schema für den Vorschlag mit. Gerade kleine Modelle liefern so zuverlässiger JSON. Bei anderen Servern lässt du die Variable weg. Der Client prüft die Antwort in beiden Fällen, weist zusätzliche Felder wie Freigaben ab und gleicht Seitenadressen mit der gewählten Website ab.

`node main.mjs` holt einmal Arbeit ab. Auf dem eigenen Server prüft `node main.mjs --watch` mit `CF_AGENT_ENVIRONMENT=own_server` bei Leerlauf alle 30 Sekunden, ob Arbeit vorliegt.

## Linux-Server über HTTPS verbinden

1. Wähle **Eigener Server** und stelle danach für jeden Client einen eigenen Vorschlagsschlüssel aus. Prüfe, dass der Container beide HTTPS-Adressen erreichen kann. Die Zertifikate müssen zu den jeweiligen Hostnamen passen. `127.0.0.1` bezeichnet innerhalb des Containers den Container selbst.
2. Baue das Image mit `docker build -t cf-external-agent .` im kopierten Verzeichnis. Lege die Einstellungen aus dem Beispiel oben außerhalb des Build-Verzeichnisses in `/etc/crawlfoundry/writer.env` ab. Verwende den zurückgegebenen Clientnamen und ersetze die folgenden Beispielwerte. Setze jede Variable nur einmal.

```dotenv
CF_AGENT_ENVIRONMENT=own_server
CF_AGENT_ID=7eb945bc-a7c8-4086-a7db-a6bb534e2ea7
CF_AGENT_MODEL=local/writer
CF_AGENT_MODEL_URL=https://model.example/v1/chat/completions
```

3. Stelle im startenden Prozess `CF_AGENT_KEY` und bei Bedarf `CF_AGENT_MODEL_TOKEN` aus dem Geheimnisspeicher bereit. Beschränke den Zugriff auf Docker und die Einstellungsdatei auf die zuständigen Betreiber.
4. Bei einer privaten Zertifizierungsstelle speicherst du ihre **öffentlichen CA-Zertifikate** als PEM-Datei unter `/etc/crawlfoundry/ca.pem`. Verwenden MCP und Modell unterschiedliche private CAs, nimm beide in die Datei auf. Die Datei muss für UID 1000 im Container lesbar sein. Private Schlüssel bleiben auf den jeweiligen Servern. Bei bereits vertrauenswürdigen Zertifikaten entfallen die beiden Zeilen mit `--mount` und `NODE_EXTRA_CA_CERTS`.

```sh
docker run --rm --name cf-writer --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --cpus=1 --memory=256m --pids-limit=64 \
  --mount type=bind,source=/etc/crawlfoundry/ca.pem,target=/run/cf-ca.crt,readonly \
  --env NODE_EXTRA_CA_CERTS=/run/cf-ca.crt \
  --env-file /etc/crawlfoundry/writer.env --env CF_AGENT_KEY --env CF_AGENT_MODEL_TOKEN \
  cf-external-agent
```

Der Container braucht keine eingehenden Ports. Die Beispielgrenzen gelten für den Client. Der Modellserver läuft separat. Wenn sich die CA-Datei ändert, starte den Client neu. Lass die Zertifikatsprüfung eingeschaltet.

Für zwei gleichzeitige Aufträge starte einen zweiten Container mit eigenem Namen, eigener Einstellungsdatei, passender `CF_AGENT_ID` und eigenem Schlüssel. Weise jede Aufgabe der richtigen Kombination aus Agent, Modell und `grantId` zu. Das Modell muss zwei Anfragen parallel verarbeiten können. `CF_AGENT_RUNS=2` lässt einen einzelnen Client zwei Aufgaben nacheinander erledigen.

Der Standardbefehl wartet bei `empty` und endet nach dem ersten erfolgreich zurückgegebenen Auftrag. Stoppe den laufenden Client bei Bedarf mit `docker stop --timeout 15 cf-writer`. Bei `stopped` und `"released":true` ist die Aufgabe zurückgegeben. Nach einem harten Abbruch kann die Übernahme aktiv bleiben. Prüfe dann den [Wiederanlauf](#nach-einem-verbindungsabbruch-fortfahren).

## Ein lokales Modell testen

Der optionale Labortest verwendet eine temporäre Datenbank, einen MCP-Server auf Loopback und zwei Befunde eines Beispielaudits. Er weist die Aufgaben per REST zu, startet den Server neu und prüft Modell und Schlüssel vor der Einreichung eines Titelvorschlags. Verwende dafür im installierten Projekt einen separaten Modellserver ohne verbrauchsabhängige Gebühren. Der Test führt den gebündelten Serverbefehl mit aktivierter Node-Berechtigungsprüfung aus und prüft das Dockerfile, ohne Docker zu starten.

Eine getestete CPU-Konfiguration nutzt [llama.cpp b13554](https://github.com/ggml-org/llama.cpp/releases/tag/b13554) mit dem unter Apache 2.0 lizenzierten Modell [Qwen2.5 0.5B Instruct Q8_0](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67). Prüfe den signierten Herkunftsnachweis der Laufzeit und den SHA-256-Wert der GGUF-Datei (`ca59ca7f13d0e15a8cfa77bd17e65d24f6844b554a7b6c12e07a5f89ff76844e`). Setze nur im Modellprozess einen temporären `LLAMA_API_KEY`. Starte den Server im Verzeichnis der geprüften Datei mit diesen Optionen.

```sh
llama-server -m qwen2.5-0.5b-instruct-q8_0.gguf --alias qwen2.5-0.5b-instruct-q8_0 --host 127.0.0.1 --port 8080 --offline --no-ui --no-agent --no-ui-mcp-proxy --no-slots --no-jinja --chat-template chatml --no-mmproj --temp 0 --seed 7 --parallel 1 --threads 4 --ctx-size 4096 --log-disable
```

Setze im Testprozess `CF_TEST_AGENT_LAB=unmetered-loopback`, `CF_TEST_AGENT_PORT=8080` und `CF_TEST_AGENT_MODEL=qwen2.5-0.5b-instruct-q8_0`. Übergib den temporären Schlüssel als `CF_TEST_AGENT_TOKEN`. Starte `node --test tests/db/external-agent-local.ts`. Prüfe, dass beide Aufgaben zurückgegeben wurden, keine Gebühren angefallen sind und die Vorschläge auf eine Prüfung warten. Beende danach den Modellserver und verwirf den temporären Schlüssel.

## Betrieb und Wiederanlauf

- Gib jedem Gerät einen eigenen Vorschlagsschlüssel. Zwei Geräte können verschiedene Aufgaben gleichzeitig bearbeiten. Nach dem Start des Modellaufrufs kann kein zweites Gerät dieselbe Auftragsversion automatisch erneut ausführen, auch nach einem Neustart. Eine Freigabe gilt nur für den geprüften Vorschlag.
- Bei einem kurzen MCP-Ausfall wiederholt der Client die Übermittlung eines Vorschlags oder die Rückgabe der Aufgabe höchstens zweimal, nach einer und nach drei Sekunden innerhalb des Zeitlimits. Im Modus `--watch` gilt das auch für die Abholung. Die Anfrage- oder Laufkennung bleibt gleich. Der Client wiederholt den Modellaufruf nie. Bei verweigertem Zugriff oder anhaltendem Ausfall beendet er sich.
- `CF_AGENT_ID` filtert optional nach der UUID des zuständigen Agenten. Die Website-Berechtigung bleibt unverändert. Eine Aufgabe braucht ein Ziel oder einen Nutzerhinweis, einen aktiven zuständigen Agenten und darf keinen wartenden oder freigegebenen Vorschlag haben.
- `CF_AGENT_RUNS` begrenzt erfolgreiche Aufgaben pro Prozess auf 1 bis 50, standardmäßig 1. `CF_AGENT_TIMEOUT_MS` begrenzt die Arbeit pro Aufgabe auf 1.000 bis 120.000 ms, standardmäßig 60.000. Der Client fordert höchstens 2.048 Ausgabetokens an. Er stoppt bei Fehlern, Schlüsselablauf, nach einer Stunde, mit Strg+C oder SIGTERM. Ob der Modellserver nach einem Abbruch weiterrechnet, entscheidet dessen Implementierung.
- Nur `task_pull` mit dem Status `claimed` liefert den Auftrag. Der Client vermerkt den Start mit `task_report`, prüft die Berechtigung während des Modellaufrufs alle fünf Sekunden und reicht das Ergebnis mit `task_propose` ein. Bei `ready` entscheidet ein Mensch.
- Berechtigte Verwalter sehen die Schlüssel unter `GET /api/v1/workspaces/{workspace}/proposers`. `POST /api/v1/workspaces/{workspace}/proposers/revoke` mit `{"grantId":"…"}` beendet die Übernahmen sofort. Um auch den Lesezugriff zu entziehen, sendet der Eigentümer `POST /api/v1/workspaces/{workspace}/settings/readers/revoke` mit `{"id":"…"}` und derselben Kennung. Der Client verlängert die Berechtigung nicht automatisch.

### Nach einem Verbindungsabbruch fortfahren

Prüfe zuerst die Aufgabe und ihren letzten Lauf in einer berechtigten Sitzung über `GET /api/v1/workspaces/{workspace}/tasks/{package}`. Wer die Zuweisung zurückzieht, zieht auch einen wartenden Vorschlag zurück.

- Bei `pickup_failed` prüfe Erreichbarkeit und TLS-Zertifikat von MCP. Vergleiche Clientnamen, Website und Umgebung. Prüfe `active` und `expiresAt` über `GET /api/v1/workspaces/{workspace}/proposers`.
- Ist der Schlüssel abgelaufen, stellt der Eigentümer einen neuen aus. Aktualisiere `CF_AGENT_KEY` und die zugehörigen Verbindungsdaten. **Lade die Aufgabe nach der Schlüsselausgabe neu.** Die Ausgabe erhöht `revision`, selbst wenn sich der Auftragstext nicht ändert. Eine alte Version führt zu HTTP 409. Weise offene Aufgaben mit der aktuellen Version der neuen `grantId` zu. Ein Neustart allein verlängert die Berechtigung nicht.
- Meldet die Abholung `same`, beendet sich der Client ohne Modellaufruf. Die Aufgabe kann noch reserviert sein. Prüfe, ob ein anderer Prozess daran arbeitet.
- Bei `unconfirmed` kann der Vorschlag schon gespeichert sein. Bei unklarer Zustellung gibt der Client die Aufgabe mit `released` zurück. Prüfe das Feld `proposal` und die Laufkennung. Ein vorhandener Vorschlag bleibt zur Prüfung stehen.
- Bei `"released":false` fehlt die Bestätigung der Rückgabe. Das kann auch nach `ready` vorkommen. Prüfe den Lauf, bevor du eingreifst.
- Fehlt der Vorschlag und ist der ursprüngliche Client gestoppt, kann ein Verwalter die Zuweisung zurückziehen und die Aufgabe mit den aktuellen Versionsständen erneut zuweisen. Verwende für jede Änderung eine neue UUID als `key`. Verwaiste Übernahmen enden spätestens 30 Minuten nach der letzten Meldung oder früher mit dem Geräteschlüssel. Nach Beginn des Modellaufrufs erfordert ein weiterer Versuch eine neue Auftragsversion.
