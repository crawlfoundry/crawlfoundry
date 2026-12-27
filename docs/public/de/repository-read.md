# GitHub verbinden und Änderungen an der Website freigeben

Verbinde eine Website mit ihrem GitHub-Projekt, dann können Agenten fertige Änderungen vorschlagen. Du gibst jede Änderung frei. Crawl Foundry öffnet danach einen Pull Request. Wenn du es erlaubst, prüft es auch die Vorschau und führt die Änderung zusammen, sobald alle Prüfungen bestanden sind. Agenten sehen dein GitHub-Konto nie. Ohne Verbindung schreiben sie nur Anleitungen.

## GitHub auf deiner Installation einrichten

Das ist ab Werk ausgeschaltet, alles andere läuft ohne GitHub wie bisher. Ein Befehl schaltet es einmalig ein. Er fragt nichts ab und startet die Anwendung kurz neu.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

Der GitHub-Dienst läuft in einem eigenen Container, der als einziger die Schlüssel besitzt. Sie gehen von GitHub direkt in diesen Dienst. Du gibst sie nie ein und kopierst sie nie, und kein Protokoll und kein Befehl zeigt sie. Der Dienst braucht ausgehenden Zugriff auf GitHub und auf die Vorschauen und Live-Seiten deiner Websites. GitHub muss deine Installation nie erreichen, einen Webhook gibt es nicht. Links für Kunden brauchen eine öffentliche HTTPS-Adresse.

GitHub schickt bei jeder Anmeldung einen Einmalcode in der Adresse zurück. Weder die Anwendung noch der mitgelieferte Caddy protokolliert diese Adressen. Für einen eigenen Nginx steht die passende Regel bei neuen Installationen schon in `nginx-location.conf`. Bei einer älteren Installation schreibt der Befehl zuerst diese Regel, lässt GitHub aus und nennt den Schritt: Übernimm die Datei in deinen HTTPS-Server, führe `nginx -t` aus, lade Nginx neu und wiederhole den Befehl. Eine von dir geänderte Datei wird nie ersetzt. Steht noch ein anderer Proxy oder ein CDN davor, schalte das Protokoll für `/api/v1/github/` auch dort aus.

1. Der Betreiber wählt unter **Einstellungen → Betreiber → Anbieter** bei GitHub **Einrichten** oder startet im Action Center unter **Agenten** **GitHub einmalig einrichten**. Das Fenster prüft zuerst, ob der Dienst läuft, und zeigt sonst den Befehl von oben. GitHub fragt dann, ob eine eigene App für diese Installation angelegt werden soll. Sie darf Metadaten, Prüfungen, Status und Deployments lesen sowie Inhalte und Pull Requests schreiben. Bei den Anbietern kommst du danach ins Fenster zurück, vom Action Center geht es direkt weiter zur Auswahl der Projekte.
2. Wähle **Mit GitHub verbinden** und gib bei GitHub einzelne oder alle Projekte frei. Wähle für die Website ein Projekt aus, das du laut GitHub verwaltest. Nur für dieses Projekt kann Crawl Foundry Dateien lesen, Änderungen vorschlagen und zusammenführen. Ein passender Name oder eine passende Website bringt das Projekt nach oben. Sonst siehst du die zuletzt geänderten Projekte zuerst oder die Liste nach Namen.
3. Zeigt das Fenster noch kein Projekt, wähle **Projekte laden**. Fehlt eines in der Liste, wähle **Projekt fehlt**. Beides führt kurz zu GitHub, lädt die Liste neu und bestätigt deine Rechte. Danach geht es im selben Fenster weiter.
4. Crawl Foundry darf jetzt die Dateien dieser Website lesen und Änderungen vorbereiten. Was nach deiner Freigabe passiert, hängt von der Stufe der Verbindung ab.

| Stufe          | Nach deiner Freigabe                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pull_request` | Crawl Foundry öffnet einen Pull Request als Entwurf und hört auf. Du führst ihn bei GitHub zusammen, danach sucht es die Änderung auf der Live-Seite. |
| `merge`        | Crawl Foundry öffnet den Pull Request, wartet auf Prüfungen und Vorschau und führt zusammen.                                                          |

Ein Wechsel der Stufe legt eine neue Verbindung an. Offene Freigaben enden, und was als Vorschlag freigegeben wurde, wird auch später nie zusammengeführt. GitHub kennt kein Recht nur für Zweige, die App braucht deshalb auf beiden Stufen Schreibrecht auf Inhalte. Den Unterschied setzt der Dienst deiner Installation durch: Bei `pull_request` schreibt er nur Zweige, die mit `cf/` beginnen.

Ein Update behält die Schlüssel und alle Verbindungen. Fällt der Dienst aus, läuft die Anwendung ohne GitHub weiter. Prüfe `services.github` mit `status` und wiederhole den Befehl. `--disable` schaltet den Dienst aus und behält Schlüssel und Verbindungen. Nach dem Einschalten läuft alles wie vorher, ohne neue App. `remove` löscht sie endgültig. Lösche dann auch die App bei GitHub unter **Developer settings → GitHub Apps**.

Der Schlüssel der App liegt im Volume `github-store` und ist nicht Teil einer Sicherung. Nach einer Wiederherstellung in ein neues Verzeichnis gelten die bisherigen Verbindungen nicht mehr, auch nicht nach dem neuen Einrichten. Gelöscht wird nichts: Konten, Projekte und Verlauf bleiben sichtbar, und Crawl Foundry nennt den Grund und den nächsten Schritt. Der Betreiber führt den Befehl dort aus und richtet die App neu ein. Danach meldest du dich je GitHub-Konto einmal an und bestätigst das Projekt jeder Website. Das bisherige Projekt ist schon ausgewählt. Bis dahin liefern Agenten nur Anleitungen, und bei einer Freigabe nennt der Dialog den Grund. Zu GitHub geht über eine alte Verbindung nichts mehr. Kunden bekommen einen neuen Link. Das gilt auch, wenn sich die öffentliche Adresse ändert. **Trennen** beendet offene Freigaben sofort. Deine Website bleibt, wie sie ist.

### Mehrere GitHub-Konten

Eine Organisation kann mit mehreren GitHub-Konten arbeiten, eigenen und denen von Kunden. In den Einstellungen der Organisation zeigt **GitHub** alle Konten und das Projekt jeder Website. Ein GitHub-Konto arbeitet immer nur mit einer Organisation dieser Installation.

- **Konto hinzufügen**, **Ich selbst**: Du meldest dich bei GitHub an und wählst dort das Konto und die Projekte. GitHub fragt, welches deiner Konten du nehmen möchtest.
- **Konto hinzufügen**, **Mein Kunde**: Du schickst einen Link. Dein Kunde braucht hier kein Konto. Gibt er bei GitHub alle Projekte frei, wählt er danach aus, welches er mit deiner Organisation teilt. Der Link gilt sieben Tage und nur einmal. Er endet auch, wenn du ihn zurückziehst oder deine Rechte sich ändern. Das kann nur ein Administrator.
- **Konto entfernen** nennt vorher jede Website, die ihr Projekt verliert, und beendet den Zugriff auch bei GitHub. Antwortet GitHub nicht, ist das Konto hier trotzdem sofort gesperrt. Crawl Foundry beendet es dort, sobald GitHub wieder antwortet. **Erneut versuchen** geht auch sofort.

Administratoren wählen aus allen freigegebenen Projekten. Gibt jemand sein ganzes GitHub-Konto frei, sehen sie auch die Namen der privaten Projekte, die diese Person verwaltet. Wer nur einzelne Websites verwaltet, sieht die Projekte, die GitHub ihm selbst bestätigt hat. Beim schon verbundenen Projekt der eigenen Website lässt sich auch dann ändern, was nach einer Freigabe passiert, wenn jemand anderes es verbunden hat. Bei der [Übergabe einer Website](site-transfer.md) wird ihr Projekt automatisch getrennt.

Schütze den Hauptzweig bei GitHub. Verlange aktuelle Prüfungen und einen aktuellen Stand und erlaube weder Ausnahmen noch direkte Pushes. Ein Projekt ohne jede Prüfung wird nie automatisch zusammengeführt.

## Eine Änderung freigeben

Eine Aufgabe mit fertiger Änderung zeigt jede betroffene Seite vorher und nachher und listet alles auf, was sich sonst in den Dateien ändert. Eine Freigabe gilt genau für diesen Stand. Sie ist höchstens 24 Stunden gültig und nur für eine angemeldete Person mit Zugriff auf die Aufgabe möglich. API-Schlüssel, MCP-Verbindungen und Agenten können nichts freigeben.

| Stand                          | Bedeutung                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prüfungen oder Vorschau laufen | Die Freigabe bleibt gültig. Crawl Foundry prüft alle 30 Sekunden bis zehn Minuten erneut.                                                         |
| Vorschau nicht lesbar          | Eine Vorschau hinter einer Anmeldung ohne gültigen Schlüssel gilt als nicht lesbar und wird nie zusammengeführt.                                  |
| Zusammengeführt                | Die Änderung ist im Projekt. Crawl Foundry sucht sie auf der Live-Website.                                                                        |
| Live                           | Die Änderung wurde auf der Live-Website gefunden.                                                                                                 |
| Zusammengeführt, nicht live    | Nach 15 Minuten wurde nichts gefunden. Die Aufgabe nennt die bekannte Ursache, etwa einen Cache oder eine fehlende Veröffentlichung.              |
| Veraltet                       | Eine Prüfung ist gescheitert, die Vorschau zeigt nicht den freigegebenen Inhalt oder das Projekt hat sich geändert. Gib die Änderung erneut frei. |

Führst du den Pull Request bei GitHub selbst zusammen oder schließt ihn, erkennt Crawl Foundry auch das. Bricht die Verbindung beim Senden ab, wähle **Erneut prüfen**. Nichts wird doppelt gesendet.

### Die API verwenden

Alle Aufrufe gehören zu einer angemeldeten Sitzung mit den Headern `X-Crawl-Session` und `X-Crawl-Access` und beginnen mit `/api/v1/workspaces/{workspace}`. `GET /repository` zeigt die Verbindung und ihre Revision. `service` ist `ready`, `setup` oder `off`, und `lost` kennzeichnet eine Verbindung, deren Schlüssel fehlen. `GET /api/v1/organizations/{organization}/github` listet die Konten und die freigegebenen Projekte. `POST /repository` mit `action` `choose`, `installationId`, `repositoryId`, `access` und `revision` verbindet eines davon. `POST /repository` mit `action` `disconnect` und `revision` beendet sie. `POST /tasks/{task}/repository` kennt diese Aktionen.

Sind Vorschauen bei Vercel geschützt, lass den Schutz an. Lege im Projekt unter **Protection Bypass for Automation** ein Geheimnis an. In den Einstellungen der Organisation fragt **GitHub** neben der Website danach, sobald eine Vorschau geschützt ist. Dort lässt es sich später auch ersetzen oder entfernen. Über die API sendest du es mit `POST /repository`, `action` `protect`, `revision` und `secret`. `secret: null` entfernt es. Nur der GitHub-Dienst speichert es, keine Antwort gibt es zurück, und es geht nur an die Vorschauadresse, die Vercel selbst bei GitHub gemeldet hat. Die Stufe `pull_request` braucht es nicht. Beide `GET`-Aufrufe oben zeigen in `preview`, was der Dienst zuletzt gesehen hat: `state` ist `open`, `protected`, `accepted` oder `refused`, ohne lesbare Vorschau `null`, und `saved` sagt, ob ein Geheimnis gespeichert ist.

| `action`    | Wirkung                                                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`    | Liest den gespeicherten Stand, ohne GitHub zu fragen.                                                                                                                   |
| `review`    | Nimmt `proposalId` und liefert die Änderung und ein `token`. In `rest` belegt eine leere Liste, dass sich sonst nichts ändert, `null` bedeutet, dass das unbekannt ist. |
| `approve`   | Nimmt `token` und `confirmed: true`. Das Token gilt einmal.                                                                                                             |
| `reconcile` | Bringt die freigegebene Änderung einen Schritt weiter.                                                                                                                  |
| `recover`   | Liest das Ergebnis eines unterbrochenen Schritts und schreibt nie zu GitHub.                                                                                            |

`draft` mit dem Grund `waiting` heißt, dass Prüfungen oder Vorschau noch laufen, `preview`, dass die Vorschau nicht lesbar war. `stale` beendet die Freigabe, mit dem Grund `rejected`, wenn GitHub abgelehnt hat, und `expired`, wenn GitHub nicht geantwortet hat und eine Minute nach Ablauf der Freigabe keinen offenen Pull Request zeigt. Eine zusammengeführte Änderung lässt sich auch dann noch auf der Website bestätigen, wenn sich die Verbindung seitdem geändert hat. Solange `draft_pending` oder `merge_pending` mit dem Grund `unknown` bestehen bleibt, wiederhole `recover` und sende nichts anderes.

Ein Agent mit einer [MCP-Verbindung](mcp.md) liest Dateien mit `task_source` und reicht vollständige neue Inhalte mit `task_propose` ein. Er darf bis zu 16 vorhandene Dateien mit je 16 KB und insgesamt 64 KB ändern. Eine JSON-Datei darf 48 KB haben, muss gültig bleiben und wird nur in einem Ordner unterhalb von `content` angenommen, zum Beispiel `content/pages/home.json`. Pfade außerhalb des verbundenen Ordners, Workflows, Konfiguration und Dateien, die nach Geheimnissen aussehen, werden abgelehnt.

Um einen Link zu korrigieren, nennt der Agent die alte Adresse als `before` und die neue als `after`. Die Änderung gilt als live, sobald die Seite auf die neue Adresse verlinkt und nicht mehr auf die alte.

## Einen Agenten ausgewählte Dateien lesen lassen

Ein Agentendienst mit [eigenem Schlüssel](agent-key.md) kann Dateien auch in einer abgeschotteten virtuellen Maschine prüfen. Das braucht einen eigenen Linux-x64-Rechner mit KVM und ist für Testinstallationen gedacht. Zusammen mit dem GitHub-Dienst oben läuft das nicht, schalte ihn vorher aus. Die Freigabe gilt für einen Lauf, einen Abruf und fünf Minuten.

- Bis zu 16 Textdateien mit je 16 KiB und insgesamt 64 KiB. Pfade beginnen im Stammverzeichnis des Projekts, zum Beispiel `web/src/header.ts`. Ordner, Platzhalter, versteckte und ausführbare Dateien und symbolische Links werden abgelehnt.
- Prüfe jede Datei vor der Freigabe auf Geheimnisse. Der automatische Filter erkennt nur bekannte Muster.
- Ändert sich der Zweig während des Abrufs, wird nichts übergeben.

Um das Lesen freizugeben, wähle **Jetzt starten** und sende `POST /tasks/{task}/repository-read` mit `action` `grant`, `confirmed: true`, der `wakeId` dieses Starts, `repositoryId`, `revision`, dem vollständigen `commit` und der Liste `paths`. Das kann nur die Person, die den Lauf gestartet hat. `action` `revoke` mit `wakeId` zieht die Freigabe zurück. Beide Aufrufe starten keinen Lauf und kosten nichts.

### Canonical-Links prüfen, bevor ein Modell Geld kostet

Ein Start kann zuerst prüfen, ob jede ausgewählte HTML-Datei genau einen gültigen Canonical-Link im `<head>` enthält. Die Prüfung ist kostenlos und läuft in der virtuellen Maschine. Erst danach wird das Modell gefragt. Es sieht die Regel und das Ergebnis, nie die Dateien.

1. Sende diesen Inhalt an `POST /tasks/{task}/start`.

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

2. Prüfe in der Antwort Auswahl, Modell, Preise, Höchstbetrag und Frist. Zum Freigeben sende den Inhalt noch einmal ohne `quote`. Ergänze `maximumCents`, eine neue UUID als `key`, `direct` mit `proof` und `expiresAt` aus dem Angebot und `"confirmed": true` innerhalb von `repositoryCheck`.
3. Der Schritt `checked` der Aufgabe zeigt `HTML canonical: pass` oder `HTML canonical: fail`. Geht die Antwort verloren, wiederhole die Anfrage mit demselben `key`.

### Profil starten und zurücknehmen

Richte den [eigenen Agentenschlüssel](agent-key.md) samt Datenbankzugang ein und lass den Agentendienst gestoppt. Installiere `templates/cf-sandboxd.service` für die virtuelle Maschine. Die Installation braucht eine HTTPS-Domain auf Port 443. Lege die Konfiguration einer GitHub-App mit Lesezugriff in `secrets/github-app` ab, Eigentümer ist die Benutzerkennung 10001, Modus 0400. Lege ein leeres Bridge-Netz `<Installations-ID>-github-egress` an und beschränke es in der Firewall auf GitHub. Eine signierte Installation braucht außerdem `CF_RELEASE_EVIDENCE` und `CF_RELEASE_PUBLIC_KEY`.

```sh
dir=/srv/crawlfoundry
node dist/cf.mjs repository-check --home "$dir"
node dist/cf.mjs repository-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
```

`repository-check` ändert nichts und startet nichts. Der Befehl muss `status: checked` melden. `repository-start` ersetzt kurz den Container der Anwendung, danach können freigegebene Aufträge Geld kosten. Prüfe vorher Zeitpläne und Budgets.

Lass vor einem Update oder einer Wiederherstellung die Aufträge auslaufen und führe `node dist/cf.mjs repository-stop --home "$dir"` aus. Wiederhole den Befehl, falls er unterbrochen wurde. Nach einem Neustart bleibt das Profil aus, bis du es wieder startest.
