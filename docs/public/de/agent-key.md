# Agenten mit eigenem Schlüssel betreiben

Eine neue Installation läuft ohne Agentendienst. Die App liest den Modellschlüssel mit der gemeinsamen Verschlüsselung der Anbieter, bis du ihn trennst. Mit den folgenden Schritten bekommt der Agentendienst einen eigenen Schlüssel für die Verschlüsselung und einen eigenen Datenbankzugang. Sobald er läuft, kann er freigegebene, kostenpflichtige Aufträge ausführen. Prüfe deshalb zuerst Zeitpläne, Höchstbeträge und Budgets.

## Wenn ein Start scheitert

Öffne eine Aufgabe im Plan. Du kannst die Adresse mit der Aufgabennummer als Lesezeichen speichern. Mit „Zurück“ schließt du die Aufgabe neben der Liste.

Wenn du die Website verwaltest, siehst du unter **Grenze ändern** die aktuelle Monatsgrenze für Agenten. Ein leeres Feld bedeutet, dass es keine Grenze gibt. Bei null Euro bleibt kein Budget. Einzelheiten zu Problemen mit dem Anbieterzugang sieht nur der Betreiber.

Connect sucht automatisch nach dem fehlenden Beleg. Bei einem direkten Kauf kannst du als Betreiber [die Originalrechnung abgleichen](invoice-check.md). Auch nach längerer Zeit belegt eine fehlende Rechnung keine Ablehnung.

Das Action Center nennt den Grund, wer ihn behebt und den Knopf, der dorthin führt. Kann nur der Betreiber helfen, steht das statt eines Knopfs da. Prüfe den Grund beim gewählten Agenten und den letzten Versuch des Zeitplans für die Website. Auch wenn alle Plätze belegt sind, kannst du einen Start anfragen. Holt niemand den Auftrag ab, endet die Anfrage mit deiner Freigabe. Prüfe nach einer Ablehnung den Grund und bestätige für einen neuen Versuch die aktuelle Vorschau.

Die Wochenkosten zeigen getrennt, was abgerechnet und was noch reserviert ist. Lehnt der Anbieter einen Aufruf vor der Arbeit eindeutig ab, kostet dieser Aufruf nichts. Frühere Arbeit kann bereits Geld gekostet haben. Ist die Annahme unklar, bleibt der Betrag reserviert. Der Betreiber bekommt die Laufkennung und kann die Rechnung prüfen. Wiederhole keinen Aufruf, um die Kosten zu klären.

## Modelle bei Connect und in der Cloud

Der Betreiber ruft die öffentliche Liste des Anbieters täglich ab. Dafür fallen keine bezahlten Probeläufe an. Connect übernimmt Modelle, Preise und Stand der Liste vom Vermittler. Bei älteren Vermittlern bleibt die bisherige Auswahl. Die Liste allein schaltet keine Käufe frei. Wenn du den Status des Schlüssels nicht sehen darfst, steht im Action Center „Verfügbarkeit unbekannt“. Das bedeutet nicht, dass der Schlüssel fehlt.

Die Empfehlung folgt der neuesten angebotenen Fassung der empfohlenen Reihe. Die automatische Wahl beachtet deine Grenzen und überspringt Modelle, die Daten speichern. Für ein solches Modell musst du die Speicherung erlauben und es selbst auswählen. Deine feste Wahl bleibt erhalten. Fällt das Modell weg, wählst du selbst ein anderes.

In der Vorschau bestätigst du die Modellfassung, die Preise, die beteiligten Anbieter, die Speicherung, den Wechselkurs und den Höchstbetrag in Euro. Ändert sich davon etwas vor dem Start, bestätigst du eine neue Vorschau. Änderungen an anderen Modellen haben keinen Einfluss. Ein laufender Auftrag behält den bestätigten Preis, solange der Verkäufer ihn noch kennt. Danach stoppt der Auftrag. Du zahlst höchstens den bestätigten Betrag.

## Schlüssel trennen

Richte OpenRouter unter **Einstellungen** → **Betreiber** → **Anbieter** ein. Gib deinen Schlüssel und die Monatsgrenze an. Crawl Foundry prüft einen neuen Schlüssel vor dem Speichern kostenlos. Die Modelle für Messungen haben keinen Einfluss auf deine Agenten. Für persönliche Abos gibt es [den eigenen Computer oder Server](external-agent.md).

Sobald du den Zugang speicherst, holt Crawl Foundry kostenlos die öffentliche Modellliste von OpenRouter. Danach wird sie täglich aktualisiert. Schlägt das fehl, bleibt die letzte Liste erhalten. Der nächste Versuch folgt innerhalb einer Stunde. Bis zur ersten Liste steht im Action Center, dass die Liste der KI-Modelle noch geladen wird. Bei Problemen zeigt dir die Einrichtung den Grund und den nächsten Schritt.

**Automatisch** wählt je nach Aufgabe ein geeignetes Modell eines bekannten Herstellers ohne Speicherung. Unter **Modelle der Agenten** kannst du für jede Aufgabe ein Modell ohne Speicherung festlegen. Ein festes Modell eines Agenten hat Vorrang. Neuere Fassungen derselben Reihe ersetzen ältere in der Auswahl. Ist dein Modell als abgelöst markiert, entscheidest du, wann du wechselst.

Unter **Modelle selbst wählen** kannst du auch andere Hersteller wählen. Speichert ein Anbieter Eingaben, siehst du vor der Auswahl seinen Namen und die bekannte Dauer. Bei Claude Opus 5.6 sind es bis zu 30 Tage. Mit dem Häkchen stimmst du für dieses Modell zu. Weise es anschließend einem Agenten fest zu. Ist die Speicherung gesperrt, kannst du als Betreiber sie im selben Fenster für alle Teams freigeben. Jedes Team muss weiterhin selbst zustimmen.

Einen einzelnen Agenten stellst du im Action Center unter **Agenten** um. Klicke dort auf sein Modell. Das Fenster zeigt **Auto**, den Nachfolger seines Modells und alle weiteren Modelle mit dem ungefähren Preis je Lauf. Speichert ein Modell Eingaben, stimmst du mit dem Speichern der Auswahl nur für dieses Modell zu. Die anderen Agenten behalten ihre Einstellung. Nutzt dein Team eine feste Modellliste, kommt das Modell dort hinzu. Das gilt genauso bei Connect und in der Cloud.

Bei einem starken Preisanstieg pausieren neue Aufträge für das Modell. Für jeden Lauf bleiben der bestätigte Höchstbetrag, der gespeicherte Preis und die Monatsgrenze des Zugangs verbindlich.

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

Für den Verkauf in der Cloud liest du nach dem Schlüsseltest mit `model-account` die Kontokennung aus, trägst die Vereinbarung ein und führst vor `agent-start` den Befehl `open-sales` aus (`close-sales` stoppt neue Verkäufe).

Mit `agent-start --slots 4` stellst du dauerhaft vier gleichzeitige Läufe ein (1 bis 8, voreingestellt sind 2). Organisationen wechseln sich ab. Handstarts haben Vorrang, bis ein geplanter Lauf fünf Minuten wartet. Dann zählt auch für ihn die bisherige Wartezeit. Solange eine andere Organisation wartet, darf deine höchstens die Hälfte der Plätze belegen, abgerundet auf ganze Plätze und mindestens einen.

```sh
node dist/cf.mjs agent-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
node dist/cf.mjs agent-stop --home "$dir"
```

Prüfe `agent.state` in der Statusausgabe. Ein laufender Prozess belegt noch keinen Zugang zum Modellanbieter. Der reguläre Worker muss weiterlaufen, denn er überwacht die Warteschlange und die Monatslimits. Führe `agent-stop` aus, wenn die Aufträge abgeschlossen sind.

## Was deine Agenten lesen können

Agenten, die in Crawl Foundry laufen, können weitere gespeicherte Daten der Website aus ihrem Auftrag nachschlagen. So kann dein Wächter einzelne Audit-Befunde prüfen und dein Agent für Inhalte die Vorgaben für einen Artikel nachlesen. Welche Ansichten verfügbar sind, hängt von der Aufgabe des Agenten und den eingeschalteten Bereichen ab. Für gekaufte Zahlen brauchst du dieselbe Freigabe wie bei MCP.

Über diese Abfragen können Agenten nichts ändern, löschen, kaufen oder exportieren. Die zusätzlichen Werkzeugbeschreibungen zählen bei den Modellkosten mit. Fällt eine Abfrage aus, kann der Agent mit seinen bisherigen Werkzeugen weiterarbeiten. Für Connect, deinen eigenen Computer und einzelne Anweisungen in der Cloud bleibt alles wie bisher.

### Dateiänderungen prüfen

Wenn Agentenläufe für dich freigeschaltet sind, kann der ausführende Agent erlaubte Dateien lesen und eine Änderung vorschlagen. Das gilt in der Cloud, mit Connect und im Eigenbetrieb. Dazu muss das GitHub-Projekt deiner Website Vorschläge zulassen. Ohne Verbindung oder passende Dateien kann der Agent weiter eine Anleitung schreiben.

Das Modell sieht den Inhalt der ausgewählten Dateien. Lesen und Vorschlagen kosten nichts extra. Die zusätzliche Eingabe zählt zum bestätigten Höchstbetrag des Laufs. Der Agent führt die Änderungen nicht aus. Prüfe den Vorschlag mit dem Hinweis **nicht getestet**, bevor du ihn freigibst. Ob ihr die Änderung auf GitHub einreicht und übernehmt, entscheiden weiterhin Menschen.

## Einen Lauf bezahlen

Ist der Anbieter ausgelastet und bestätigt, dass der Aufruf kostenlos war, kann der Agent es im selben Lauf und Budget einmal erneut versuchen. Fehlt dir die Startbestätigung, sende dieselbe Anfrage mit demselben Schlüssel erneut. Nach einer Ablehnung oder nach Ablauf prüfst du ein neues Angebot.

Nur als Betreiber siehst du Einzelheiten zu Zugang, Guthaben, Grenzen und Wechselkurs beim Anbieter. Verbindungen verbergen auch persönliche Ausgabengrenzen. Als Betreiber bekommst du je Ablehnungsgrund höchstens eine E-Mail pro Tag nach UTC. Bei unklarer Abrechnung bekommst du für jeden betroffenen Lauf eine eigene E-Mail.

Im Eigenbetrieb bezahlt der Betreiber den Modellanbieter direkt. Er muss aktiver Inhaber der Organisation mit Zugriff auf alle ihre Websites sein und das lokale Guthaben muss unbenutzt sein. Crawl Foundry schlägt nichts auf und verändert das Guthaben nie.

Öffne eine Aufgabe und prüfe Modell, Tokenpreise, Wechselkurs und Höchstbetrag, bevor du **Jetzt starten** wählst. Das Angebot gilt fünf Minuten und für einen Start. Ändern sich Aufgabe, Modell, Schlüssel oder Preis, brauchst du ein neues Angebot. Ist die Antwort des Anbieters unklar, bleibt der Betrag reserviert. [Prüfe ihn mit dem Originalbeleg](invoice-check.md), statt noch einmal zu starten.

Nach Zeitplan starten Agenten erst, wenn der Betreiber das einmal bestätigt hat. Im Action Center zeigt **Agenten** → **Zeitplan der Agenten** Tempo, Zahler und die Summe der Monatsgrenzen. Prüfe sie und wähle **Zeitplan bestätigen**. Über die API liefert `GET /api/v1/organizations/{org}/agents/schedule` denselben Stand. Bestätige genau ihn mit `PUT` und `{"active":true,"revision":0,"stamp":"…"}`. Jeder Termin ist danach ein eigener Lauf mit eigenem Höchstbetrag. Ein schnelleres Tempo, eine höhere Grenze oder ein anderer Zahler braucht eine neue Bestätigung. Von mehreren verpassten Terminen wird höchstens einer nachgeholt. **Zeitplan ausschalten** oder `{"active":false,"revision":1}` beendet ihn.

**Lauf stoppen** auf der Seite der Aufgabe oder `POST /api/v1/workspaces/{workspace}/tasks/{task}/stop` beendet einen Lauf. Ein bereits gesendeter Modellaufruf wird noch bezahlt, weitere folgen nicht.

## Passwortwechsel, Update und Wiederherstellung

- Passwortwechsel. Stoppe den Agentendienst, wiederhole `\password cf_agent`, ersetze die Datei und starte den Dienst wieder. Bestehende Sitzungen laufen nach einem Passwortwechsel weiter. Prüfe deshalb, dass keine mehr offen ist.
- Update. Ein Update gibt der Rolle die Rechte der neuen Version selbst. Den Agentendienst startet es nicht. Starte ihn wieder mit `agent-start`.
- Wiederherstellung. Eine Sicherung nach der Umstellung behält die Trennung. Die wiederhergestellte Rolle hat weder Login noch das Recht, sich zu verbinden. Stoppe die Installation, wiederhole `agent-isolate`, starte sie, führe die `GRANT`-Befehle aus `deploy/agent-role.sql` ohne `CREATE ROLE` aus, setze ein neues Passwort, schalte den Login frei und gib den API-Schlüssel erneut ein.
- Stilllegen. Führe nach `agent-stop` den Befehl `ALTER ROLE cf_agent NOLOGIN` aus. Die App behält ihren getrennten Schlüssel. Binde nie ersatzweise die Dateien `worker` oder `providers-key` ein und starte diese Installation nie mit einer älteren Version des Installers.
