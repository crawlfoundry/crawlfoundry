# Agenten mit eigenem Schlüssel betreiben

Eine neue Installation läuft ohne Agentendienst. Die App liest den Modellschlüssel mit der gemeinsamen Verschlüsselung der Anbieter, bis du ihn trennst. Mit den folgenden Schritten bekommt der Agentendienst einen eigenen Schlüssel für die Verschlüsselung und einen eigenen Datenbankzugang. Sobald er läuft, kann er freigegebene, kostenpflichtige Aufträge ausführen. Prüfe deshalb zuerst Zeitpläne, Höchstbeträge und Budgets.

## Schlüssel trennen

Der Eintrag für OpenRouter unter **Einstellungen** → **Betreiber** → **Anbieter** braucht einen Schlüssel, die erlaubten Modelle, ein Monatslimit und einen erfolgreichen Verbindungstest. Teste nach jeder Änderung erneut. Der Test belegt nicht, dass jedes Modell gerade erreichbar ist. Persönliche Abos gehören nicht hierher. Für eigene Modelle oder dein eigenes KI-Konto gibt es [den eigenen Computer oder Server](external-agent.md).

Crawl Foundry liest täglich die öffentliche Modellliste von OpenRouter. Ein neues Modell steht deinen Agenten erst nach einem kurzen Test mit einer erfundenen Website zur Verfügung. Wähle dafür auf derselben Seite unter **Modelle der Agenten** den Knopf **Modelle testen**, prüfe Modelle und Höchstbetrag und bestätige. Der Test läuft einmal, OpenRouter rechnet ihn direkt ab, und alle Tests eines Monats kosten zusammen höchstens 1 EUR. Bestandene Modelle ersetzen ältere derselben Reihe. Bis zum ersten Test gelten die eingebauten Modelle.

Darunter steht für **Stratege**, **Beobachter**, **Erstellen** und **Prüfer** jeweils **Immer das neueste**. Legst du ein Modell fest, nutzen es alle Agenten mit dieser Aufgabe, für die kein eigenes gewählt ist. Modelle, die Eingaben speichern, wählt Crawl Foundry nie von selbst. Das gilt auch für Claude Opus 5.6, dessen Eingaben Anthropic 30 Tage aufbewahrt.

Sichere die Installation, pausiere Importe und Agenten und lass laufende Aufträge abschließen. Halte den API-Schlüssel bereit. Führe die Befehle auf dem Installationsrechner im passenden Quellverzeichnis aus.

```sh
dir="$HOME/crawl/instance"
node dist/cf.mjs stop --home "$dir"
node dist/cf.mjs agent-isolate --home "$dir" --confirm
node dist/cf.mjs start --home "$dir"
```

Gib danach den OpenRouter-Schlüssel unter **Einstellungen** → **Betreiber** → **Anbieter** erneut ein. Speichern ohne Schlüssel behält den alten verschlüsselten Wert, den die App nicht mehr lesen kann. Suche vor dem nächsten Schritt im Protokoll der App nach `provider_setting.unreadable`. Importierst du den Schlüssel aus einer Datei, setze für den Import `CF_AGENT_KEY_MODE=isolated`.

## Datenbankzugang anlegen

Das ist einmal je Installation nötig und erst nach `agent-isolate`. Gibt es die Rolle schon vorher, scheitert jede Sicherung mit `PostgreSQL backup or restore failed`. Erzeuge im Passwortmanager ein Passwort aus 32 zufälligen Bytes als 64 kleine Hexzeichen. Prüfe `deploy/agent-role.sql` und führe den Block als Administrator aus.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
cfpsql() {
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" \
    exec "$@" -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d crawl
}
cfpsql -T < deploy/agent-role.sql && cfpsql
```

Gib in der geöffneten Sitzung diese Befehle ein.

```sql
SET password_encryption = 'scram-sha-256';
\password cf_agent
ALTER ROLE cf_agent LOGIN;
\q
```

Lege dasselbe Passwort einzeilig in `$dir/secrets/agent` ab. Das Installationsverzeichnis und `secrets` bleiben auf Modus 0700, die Datei auf 0444, damit die Benutzerkennung 1000 im Container sie lesen kann. Übergib nie ein Passwort als Befehlsargument.

## Starten und stoppen

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

Prüfe `agent.state` in der Statusausgabe. Ein laufender Prozess belegt noch keinen Zugang zum Modellanbieter. Der reguläre Worker muss weiterlaufen, denn er überwacht die Warteschlange und die Monatslimits. Führe `agent-stop` aus, wenn die Aufträge abgeschlossen sind.

## Einen Lauf bezahlen

Im Eigenbetrieb bezahlt der Betreiber den Modellanbieter direkt. Er muss aktiver Inhaber der Organisation mit Zugriff auf alle ihre Websites sein und das lokale Guthaben muss unbenutzt sein. Crawl Foundry schlägt nichts auf und verändert das Guthaben nie.

Öffne eine Aufgabe und prüfe Modell, Tokenpreise, Wechselkurs und Höchstbetrag, bevor du **Jetzt starten** wählst. Das Angebot gilt fünf Minuten und für einen Start. Ändern sich Aufgabe, Modell, Schlüssel oder Preis, brauchst du ein neues Angebot. Ist die Antwort des Anbieters unklar, bleibt der Betrag reserviert. [Prüfe ihn mit dem Originalbeleg](invoice-check.md), statt noch einmal zu starten.

Nach Zeitplan starten Agenten erst, wenn der Betreiber das einmal bestätigt hat. Im Action Center zeigt **Agenten** → **Zeitplan der Agenten** Tempo, Zahler und die Summe der Monatsgrenzen. Prüfe sie und wähle **Zeitplan bestätigen**. Über die API liefert `GET /api/v1/organizations/{org}/agents/schedule` denselben Stand. Bestätige genau ihn mit `PUT` und `{"active":true,"revision":0,"stamp":"…"}`. Jeder Termin ist danach ein eigener Lauf mit eigenem Höchstbetrag. Ein schnelleres Tempo, eine höhere Grenze oder ein anderer Zahler braucht eine neue Bestätigung. Von mehreren verpassten Terminen wird höchstens einer nachgeholt. **Zeitplan ausschalten** oder `{"active":false,"revision":1}` beendet ihn.

**Lauf stoppen** auf der Seite der Aufgabe oder `POST /api/v1/workspaces/{workspace}/tasks/{task}/stop` beendet einen Lauf. Ein bereits gesendeter Modellaufruf wird noch bezahlt, weitere folgen nicht.

## Passwortwechsel, Update und Wiederherstellung

- Passwortwechsel. Stoppe den Agentendienst, wiederhole `\password cf_agent`, ersetze die Datei und starte den Dienst wieder. Bestehende Sitzungen laufen nach einem Passwortwechsel weiter. Prüfe deshalb, dass keine mehr offen ist.
- Update. Ein Update gibt der Rolle die Rechte der neuen Version selbst. Den Agentendienst startet es nicht. Starte ihn wieder mit `agent-start`.
- Wiederherstellung. Eine Sicherung nach der Umstellung behält die Trennung. Die wiederhergestellte Rolle hat weder Login noch das Recht, sich zu verbinden. Stoppe die Installation, wiederhole `agent-isolate`, starte sie, führe die `GRANT`-Befehle aus `deploy/agent-role.sql` ohne `CREATE ROLE` aus, setze ein neues Passwort, schalte den Login frei und gib den API-Schlüssel erneut ein.
- Stilllegen. Führe nach `agent-stop` den Befehl `ALTER ROLE cf_agent NOLOGIN` aus. Die App behält ihren getrennten Schlüssel. Binde nie ersatzweise die Dateien `worker` oder `providers-key` ein und starte diese Installation nie mit einer älteren Version des Installers.
