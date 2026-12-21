# Getrennter Schlüssel für den Agentendienst

Eine neue [Installation](betrieb.md) läuft ohne Agentendienst. Die App verwendet den gemeinsamen Anbieterschlüssel, bis du OpenRouter ausdrücklich umstellst. Sobald der Agentendienst startet, kann er freigegebene, kostenpflichtige Aufträge ausführen. Prüfe deshalb zuerst Zeitpläne, Höchstbeträge und Budgets.

## Umstellen

Trage in der OpenRouter-Einstellung die erlaubten Modellkennungen aus dem [Plattformkatalog](../../packages/core/src/providers/agent-models.ts) ein. Setze ein positives Monatslimit und teste die Verbindung nach jeder Änderung erneut. Für die Anzeige in der Agentenliste braucht es einen lesbaren Schlüssel, einen erfolgreichen Test dieser Version, ein freies Betreiberbudget und mindestens eine bearbeitbare Website mit zulässigem Zahler. Der Agentendienst verwendet nur ausgewählte Katalogeinträge. Der Schlüsseltest belegt weder die aktuelle Erreichbarkeit jedes einzelnen Modells noch den Start des optionalen Agentendienstes. Für einen Einkauf sind weitere Prüfungen und Freigaben nötig. Verwende hier keine persönlichen Abos. [Lokale Modelle](externer-agent.md) haben einen eigenen Zugangsweg.

Sichere die Installation. Pausiere Importe, Agenten und andere OpenRouter-Aufträge und lass laufende Aufträge abschließen. Halte den API-Schlüssel zur erneuten Eingabe bereit. Führe die Befehle auf dem Installationsrechner im Quellverzeichnis der passenden Version aus.

```sh
dir="$HOME/crawl/instance"
node dist/cf.mjs stop --home "$dir"
node dist/cf.mjs agent-isolate --home "$dir" --confirm
node dist/cf.mjs start --home "$dir"
```

Der Installer leitet `secrets/agent-key` aus Installationskennung und Signaturschlüssel ab. Er setzt `CF_AGENT_KEY_MODE=isolated` für die App und den optionalen Agentendienst. Beim regulären Start bleibt der Agentendienst aus. Gib unter Einstellungen → Instanz → Anbieter den OpenRouter-Schlüssel erneut ein. Speichern ohne Eingabe behält den alten verschlüsselten Wert bei. Für einen separaten Import setze `CF_AGENT_KEY_MODE=isolated` und ersetze nur diesen Eintrag. Prüfe das App-Protokoll vor dem nächsten Schritt auf `provider_setting.unreadable`.

## Datenbankzugang

Lass nach den Migrationen einschließlich `agent_worker_role.sql` die [Berechtigungen](../../deploy/agent-role.sql) von der Datenbankadministration prüfen. Führe den Shell-Block als Administrator einmal pro neuem Cluster aus. Gib die SQL-Befehle in der geöffneten psql-Sitzung ein. Das Skript lehnt eine vorhandene Rolle ab. Prüfe bestehende Rechte gesondert, auch bei Updates. Erzeuge im Passwortmanager ein eigenes Passwort aus 32 zufälligen Bytes als 64 kleine Hexzeichen.

```sh
project=$(node -p "require(process.argv[1]).id" "$dir/instance.json")
cfpsql() {
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" \
    exec "$@" -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d crawl
}
cfpsql -T < deploy/agent-role.sql && cfpsql
```

```sql
SET password_encryption = 'scram-sha-256';
\password cf_agent
ALTER ROLE cf_agent LOGIN;
\q
```

Lege dasselbe Passwort einzeilig in `$dir/secrets/agent` ab. Halte das Installationsverzeichnis und dessen Unterverzeichnis `secrets` auf Modus 0700. Verwende wie für die übrigen Zugangsdaten eine reguläre Datei, die die Containerkennung 1000 lesen kann (0444 im geschützten Verzeichnis). Übergib keine Passwörter als Befehlsargumente.

## Starten und stoppen

Starte den Dienst erst nach Prüfung der Zugänge und Freigaben. Prüfe `agent.state` in der Statusausgabe. Ein laufender Prozess bestätigt noch keinen Anbieterzugriff. Den letzten Befehl führst du aus, wenn du den Dienst nach Abschluss der Aufträge stoppen willst.

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

Das [Compose-Profil](../../deploy/templates/agent.yaml) startet `CF_TASK=agent` mit der Rolle `cf_agent`, den schreibgeschützten Dateien `agent` und `agent-key` und einem eigenen ausgehenden Netzwerk. Die regulären Worker bleiben für monatliche Limits und die Überwachung von pg-boss erforderlich. Diese Trennung der Zugangsdaten isoliert keinen Kundencode. In der lokalen Entwicklung teilen sich mehrere Dienste einen Prozess.

## Einzelnen Lauf bezahlen

Im Eigenbetrieb bezahlt der Installationsbetreiber die Modellaufrufe direkt beim Anbieter. Dafür muss er in dieser Organisation aktiver Inhaber mit Zugriff auf alle Websites sein. Das lokale Guthabenkonto muss im unbenutzten Ausgangszustand sein. Dieser Start belastet kein Guthaben. Eine [einzelne Cloud-Anweisung](agent-cloud-offer.md) hat eine eigene Freigabe und API. Modellaufträge über Connect bleiben gesperrt.

Öffne das Arbeitspaket und prüfe vor **Jetzt starten** Modell, Tokenpreise, Wechselkurs und Euro-Höchstbetrag. Das Angebot gilt fünf Minuten für einen manuellen Start. Änderungen an Aufgabe, Modell, Zugang oder Tarif erfordern ein neues Angebot. Der Zeitplan allein gibt keine Ausgaben frei. Jeder Aufruf braucht eine eigene Reservierung innerhalb des freigegebenen Betrags und der Betreibergrenzen.

Die ausgewiesenen Kosten sind der Einkauf des Betreibers. Es gibt keinen Softwareaufschlag und keine Guthabenbuchung. Bei unklarer Antwort bleiben die Beträge reserviert. Prüfe den Originalbeleg mit `agent-receipts` und schließe den offenen Vorgang über `reconcile-agent` ab. Starte für die Klärung keinen weiteren Lauf.

## Rotation, Updates und Wiederherstellung

- Stoppe vor einem Passwortwechsel den Agentendienst, prüfe, dass keine Sitzungen mehr offen sind, wiederhole `\password cf_agent`, ersetze die Datei und starte den Dienst gezielt. Eine Passwortänderung beendet bestehende Sitzungen nicht. Widerrufe ausgemusterte API-Schlüssel.
- Auch nach dem Stoppen des Agentendienstes bleibt die App im getrennten Modus. Der normale Start, Updates und die automatische Rückkehr nach einem abgebrochenen Update starten den Agentendienst nicht. Deaktiviere bei der Stilllegung nach dem Stoppen den Login mit `ALTER ROLE cf_agent NOLOGIN`. Binde niemals ersatzweise `worker` oder `providers-key` ein.
- Sicherungen aus dem getrennten Modus behalten die Einstellung. Die Wiederherstellung legt eine deaktivierte Rolle `cf_agent` an, damit PostgreSQL die Berechtigungen übernehmen kann. Wiederhole danach die Umstellung bei gestoppter Installation für die neue Schlüsselableitung. Lass die Datenbankadministration die Rolle prüfen und die geprüften Rechte einschließlich `CONNECT` aus dem Skript ohne `CREATE ROLE` erneut vergeben. Setze ein neues Passwort, aktiviere den Login und gib den API-Schlüssel erneut ein.
- Frühere Sicherungen vor der Umstellung enthalten diese Einstellung nicht. Stelle bei bisher manueller Konfiguration den Installer auf den getrennten Modus um und prüfe eine neue Sicherung vor der Wiederherstellung. Verwende für eine getrennte Installation keinen älteren Installer.
