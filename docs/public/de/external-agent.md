# Agenten auf dem eigenen Computer oder Server

Du arbeitest schon mit Claude Code, Codex oder Gemini CLI? Am einfachsten [verbindest du das Programm](mcp-actions.md) und sagst „Arbeite meine Aufgaben ab“. Die beiden Wege auf dieser Seite kommen ohne geöffnetes Programm aus.

Verbinde einen Computer mit deinem eigenen KI-Konto oder lass ein Modell auf eigener Hardware Vorschläge schreiben. In beiden Fällen gibst du jedes Ergebnis frei und Crawl Foundry berechnet nichts.

## Das eigene KI-Konto auf dem Computer nutzen

Verwalter können im Action Center einen Computer je Organisation verbinden. Dort führt ein Docker-Paket das offizielle Programm des Anbieters aus: Claude Code, Codex oder Gemini CLI. Die Agenten behalten dieselben Rollen, Werkzeuge und Freigaben wie in der Cloud. Dein Anbieter rechnet über dein Konto ab.

Das Paket braucht ein aktuelles Docker Desktop oder unter Linux die Docker Engine mit Compose. Docker Desktop ist in größeren Firmen kostenpflichtig. Das Paket hat keinen Zugriff auf deine Dateien, deinen Benutzerordner oder Docker selbst.

1. Wähle dein Programm im Action Center und kopiere den Befehl. Der Code darin gilt einmal und 15 Minuten lang.
2. Füge den Befehl in ein Terminal ein. Das Paket verbindet sich, lädt das Programm beim Anbieter und prüft die Prüfsumme.
3. Füge auf Nachfrage einen API-Schlüssel deines Anbieters ein. Er bleibt in einem Docker-Speicher auf deinem Computer. Crawl Foundry erhält ihn nie.

Wähle **Dein Computer** als Arbeitsort. Das Action Center zeigt dann Programm, Version, Anmeldung und die letzte Meldung des Computers. Ist der Computer aus, pausiert die Arbeit. Ein Agent mit festem Modell startet nur, wenn das Programm auf deinem Computer dieses Modell bietet. Wähle sonst Automatisch. Aufgabentexte und Messwerte gehen von deinem Computer an deinen Anbieter. Dafür gilt dein Vertrag mit ihm.

| Aufgabe                        | Befehl                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------- |
| Aktualisieren und neu starten  | `docker compose -f oci://ghcr.io/crawlfoundry/computer:1.0.0 up -d --pull always` |
| Neu anmelden                   | `docker compose -f oci://ghcr.io/crawlfoundry/computer:1.0.0 run --rm start`      |
| Alles samt Anmeldung entfernen | `docker compose -p crawlfoundry-computer down --volumes`                          |

Trennst du den Computer im Action Center, endet sein Geräteschlüssel sofort. Entferne auch das Paket auf dem Computer, damit die Anmeldung gelöscht wird.

### Betrieb auf deiner Installation

Der [Agentendienst](agent-key.md) muss laufen. Er liest Aufgaben und führt jedes Werkzeug aus, der Webserver reicht nur Nachrichten weiter. `CF_COMPUTER_PACKAGE` nennt die Adresse des Pakets. Ohne sie bietet die App keinen eigenen Computer an. Die Anmeldung mit einem Abo statt eines API-Schlüssels ist eine Vorschau und ausgeschaltet. `CF_COMPUTER_SUBSCRIPTION=1` schaltet sie ein und muss für den Webserver und den Agentendienst gesetzt sein. Prüfe vorher die Bedingungen des Anbieters. Mit einem Abo bearbeitet der Computer nur Aufgaben, deren letzte Anweisung von der Person stammt, die ihn verbunden hat.

Nach einer Wiederherstellung gilt kein früherer Geräteschlüssel. Verbinde den Computer neu.

## Ein Modell auf eigener Hardware verwenden

Ein kleiner Client nimmt eine offene Aufgabe einer Website, lässt dein Modell eine Anleitung schreiben und reicht sie zur Freigabe ein. Das Modell sieht die Domain, die Aufgabe mit deinen Anweisungen und das bestätigte Firmenprofil. Ziele, Notizen und Dokumente bleiben in Crawl Foundry. Der Client hat keine Werkzeuge und keinen Zugriff auf Dateien. Freigeben oder veröffentlichen kann er nicht.

Du brauchst Node 24 und einen eigenen Modellserver, der OpenAI-kompatible Chat Completions annimmt. Abos und gehostete Modell-Gateways sind hier nicht erlaubt. Die Einrichtung läuft über die API in einer angemeldeten Sitzung. Lies zuerst `GET /api/v1/dashboard` und sende bei jedem Aufruf `identity.session` als `X-Crawl-Session` und die passende `accessRevision` als `X-Crawl-Access`.

### Agent und Schlüssel vorbereiten

1. Arbeitsort. Lies `environment.revision` aus `GET /api/v1/organizations/{org}/agents`. Sende sie mit `PUT /api/v1/organizations/{org}/agent-environment` und `{"kind":"own_computer","revision":0}` oder `own_server` für einen Server. Im Action Center heißen sie **Dein Computer** und **Dein Server**. Die Wahl gilt für alle Agenten der Organisation und macht frühere Zuweisungen ungültig.
2. Agent. Lege mit `POST /api/v1/organizations/{org}/agents` einen Agenten an oder ändere einen vorhandenen mit `PATCH …/agents/{agentId}`. Für ein festes Modell trägst du genau die Kennung ein, die dein Server verwendet. Mit **Auto** nutzt der Stratege das Modell, das du im Programm auf deinem Computer eingestellt hast, sofern der Aufgabe kein Modell zugewiesen ist. Das gilt auch bei einem Zeitplan. Modelle, die laut Liste Eingaben speichern, überspringt er dabei.

   ```json
   {
     "agentId": "df10a609-2389-47a2-8613-c1c5f8c13e4e",
     "type": "strategist",
     "workspaceId": null,
     "name": null,
     "instructions": "",
     "workTypes": [],
     "pace": "daily",
     "state": "active",
     "budgetCents": 0,
     "model": {
       "policy": "fixed",
       "fixedModel": { "provider": "crawlfoundry", "model": "local/writer" }
     }
   }
   ```

3. Schlüssel. Der Inhaber sendet `POST /api/v1/workspaces/{workspace}/proposers` mit einer neuen UUID als `requestId`, einem Namen als `client`, der `domain` und `"confirmed": true`. Das `token` in der Antwort wird einmal angezeigt und gilt eine Stunde oder mit `hours` 1 bis 720 Stunden. Es lässt sich nicht verlängern. Bewahre die `grantId` für den Widerruf auf. Jeder Rechner braucht einen eigenen Schlüssel.

### Client starten

Der Client gehört zu deiner Version. [Prüfe das Paket](update-policy.md) und kopiere nur `Dockerfile`, `LICENSE` und `main.mjs` aus `updates/VERSION/dist/external-agent` im Installationsverzeichnis in einen leeren Ordner. Vergleiche die SHA-256-Summen mit den geprüften Originalen und wiederhole das nach jedem Update. Setze diese Variablen und übernimm `CF_AGENT_KEY` aus einem Geheimnisspeicher.

```dotenv
CF_AGENT_MCP=https://crawl.example/mcp
CF_AGENT_CLIENT=office-agent
CF_AGENT_WORKSPACE=692680a7-6bd7-41aa-b9d8-38d4c814045e
CF_AGENT_DOMAIN=garden.example
CF_AGENT_ENVIRONMENT=own_computer
CF_AGENT_MODEL=local/writer
CF_AGENT_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions
CF_AGENT_CONSENT=self-hosted-inference-and-proposals
```

`node --permission main.mjs` bearbeitet eine Aufgabe. Mit `--watch` fragt der Client alle 30 Sekunden nach. Der Modellserver muss die angefragte Kennung in `model` zurückgeben, sonst wird nichts eingereicht. Verwende HTTPS, außer auf demselben Rechner.

| Variable                            | Zweck                                                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `CF_AGENT_MODEL_TOKEN`              | Zugangsschlüssel deines Modellservers                                                                                                         |
| `CF_AGENT_MODEL_FORMAT=json_schema` | Hilft kleinen Modellen, im richtigen Format zu antworten, falls der Server das unterstützt                                                    |
| `CF_AGENT_ID`                       | Nimmt nur Aufgaben dieses Agenten                                                                                                             |
| `CF_AGENT_RUNS`                     | Aufgaben je Start, 1 bis 50, Vorgabe 1                                                                                                        |
| `CF_AGENT_HOURS`                    | Laufzeit mit `--watch`, 1 bis 590 Stunden, Vorgabe 1. Ab 2 Stunden bis zu 5.000 Aufgaben, und der Client wartet einen Ausfall des Servers ab. |
| `CF_AGENT_TIMEOUT_MS`               | Zeit je Aufgabe, 1.000 bis 120.000, Vorgabe 60.000                                                                                            |
| `CF_AGENT_LOCAL_SLOT`               | Clients mit demselben Namen auf diesem Rechner arbeiten nacheinander                                                                          |

### Im Container betreiben

Baue das Image im kopierten Ordner mit `docker build -t cf-external-agent .`. Speichere die Variablen in `/etc/crawlfoundry/writer.env` mit `CF_AGENT_ENVIRONMENT=own_server` und einer HTTPS-Adresse für das Modell und übergib die beiden Schlüssel aus der Umgebung. Im Container meint `127.0.0.1` den Container selbst.

```sh
docker run --rm --name cf-writer --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --cpus=1 --memory=256m --pids-limit=64 \
  --mount type=bind,source=/etc/crawlfoundry/ca.pem,target=/run/cf-ca.crt,readonly \
  --env NODE_EXTRA_CA_CERTS=/run/cf-ca.crt \
  --env-file /etc/crawlfoundry/writer.env --env CF_AGENT_KEY --env CF_AGENT_MODEL_TOKEN \
  cf-external-agent
```

Lass die Zeilen mit `--mount` und `NODE_EXTRA_CA_CERTS` weg, wenn deine Zertifikate öffentlich vertraut sind. Bei einer privaten Zertifizierungsstelle enthält die Datei nur deren öffentliche Zertifikate. Stoppe den Client mit `docker stop --timeout 15 cf-writer`. `"released":true` bestätigt, dass die Aufgabe zurückgegeben wurde.

### Eine Aufgabe einem Client zuweisen

Ohne Zuweisung darf jeder passende Client eine offene Aufgabe nehmen. Um einen auszuwählen, lies `GET /api/v1/workspaces/{workspace}/tasks/{task}/assignment` und sende deine Wahl mit `POST` an dieselbe Adresse.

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

`key` ist eine neue UUID. Die übrigen Werte stehen in der Antwort, die Clients unter `devices`. Die Aufgabe braucht ein Ziel oder eine Anweisung in `text`. `"current": false` kennzeichnet eine Zuweisung, die nicht mehr gilt, weil sich Aufgabe, Agent oder Arbeitsort geändert haben. Zum Zurückziehen sende `agentId` und `model` als `null`. Eine bereits an ein Modell gesendete Aufgabe lässt sich nicht zurückholen.

### Probleme beheben

- `pickup_failed`: Prüfe Verbindung, Zertifikat, Clientnamen, Website und Arbeitsort und mit `GET /api/v1/workspaces/{workspace}/proposers`, ob der Schlüssel noch gilt.
- Schlüssel abgelaufen: Stelle einen neuen aus, lade die Aufgabe neu und weise sie der neuen `grantId` zu. Eine alte `revision` wird mit 409 abgelehnt.
- `slot_busy`: Ein anderer Client auf diesem Rechner arbeitet gerade. `slot_unavailable`: Die Sperre ließ sich nicht anlegen.
- `same`: Die Aufgabe wird bereits bearbeitet.
- `unconfirmed`: Der Vorschlag ist möglicherweise angekommen. Sieh in der Aufgabe nach, bevor du erneut startest.
- `"released":false`: Die Rückgabe ist nicht bestätigt. Eine verlassene Aufgabe ist spätestens nach 30 Minuten wieder frei.

Der Client fragt ein Modell je Stand einer Aufgabe nur einmal, auch nach einem Neustart. Hat das Modell schon begonnen, braucht die Aufgabe eine neue Anweisung. Einen Schlüssel ziehst du mit `POST /api/v1/workspaces/{workspace}/proposers/revoke` und `{"grantId":"…"}` zurück. Um auch das Lesen zu beenden, sendet der Inhaber dieselbe Kennung als `{"id":"…"}` an `POST /api/v1/workspaces/{workspace}/settings/readers/revoke`.
