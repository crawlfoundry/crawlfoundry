# Änderungen an Suchmaschinen melden

Mit IndexNow sagst du Suchmaschinen, welche Seiten deiner Website neu, geändert oder gelöscht sind. Bing, Yandex, Seznam, Naver und Yep nehmen teil und geben Meldungen untereinander weiter. **Google nimmt nicht teil.** Eine Meldung ist kostenlos und verspricht keinen Besuch und keinen Platz im Index.

## Einrichten

Du brauchst ein Konto mit Bearbeitungsrecht und Zugang zu den Dateien deiner Website. Der Betreiber muss nichts hinterlegen.

1. Öffne die Einstellungen der Website, dann **Verbindungen**, und wähle bei IndexNow **Verbinden**.
2. Wähle **Schlüsseldatei anlegen** und lade die Datei herunter.
3. Lege sie unverändert in das Hauptverzeichnis deiner Website. Sie muss unter der angezeigten Adresse direkt erreichbar sein, ohne Weiterleitung.
4. Wähle **Datei prüfen**. Findet Crawl Foundry die Datei, sind Meldungen möglich.

Die Datei beweist den Suchmaschinen, dass die Meldungen von dir kommen. Lass sie liegen. Der Schlüssel ist kein Geheimnis, jeder kann die Datei lesen. Er gehört nur zu dieser Website, und eine andere Domain bekommt einen neuen.

## Melden

Öffne das **Action Center**, dann **Meldungen**. Jede Änderung, die in den letzten sechs Wochen live gegangen ist, geht hier denselben Weg: live, gemeldet, bei Google, gemessen. Wo etwas fehlt, steht der Knopf dafür.

- **Melden** öffnet die Seiten einer Änderung. Einzelne Seiten kannst du weglassen. Der Knopf nennt die Anzahl, etwa **3 Seiten melden**. Ohne Auswahl meldest du alle offenen Änderungen, sonst nur die ausgewählten. Fehlt die Schlüsseldatei noch, legst du sie im selben Fenster an.
- **Bei Google prüfen** fragt deine verbundene Search Console, ob eine Seite im Index ist und wann Google sie zuletzt abgerufen hat. Ist eine Seite nicht im Index, siehst du den Grund und das Datum der Prüfung. Google nimmt keine Meldung einzelner Seiten an, die Prüfung zeigt also nur den Stand und beschleunigt nichts.
- Google erlaubt je Property 2.000 Prüfungen in 24 Stunden. Die Zeile unter der Tabelle nennt den heutigen Verbrauch.
- Angekommen ist eine Änderung, wenn alle ihre Seiten im Index sind und Google sie nach der Änderung abgerufen hat. Meldungen und Prüfungen von vor der Änderung zählen nicht.
- Nach 14 Tagen ist eine Meldung nicht mehr nötig. Bis dahin waren die Suchmaschinen meist schon da.

Crawl Foundry meldet nichts von selbst. Auch ein [verbundenes Programm](mcp.md) mit dem Recht `run` im Bereich Audit kann melden. `actions_get` mit `view: reports` liest dieselbe Tabelle, mit `open` nur, was noch auf eine Meldung oder auf Google wartet.

Geht eine Änderung aus dem Action Center live, nutze `actions_get` mit `view: change` und `taskId` für die einzelne Änderung. Die Liste erhältst du mit `actions_list` und `view: changes`. Die Seiten stehen unter `next`. `report_pages` heißt, dass `index_now_submit` sie melden kann, `place_key_file`, dass die Schlüsseldatei noch fehlt. Der Vorschlag bleibt 14 Tage oder bis die Seiten gemeldet sind. Ihn sehen nur Personen, die bearbeiten dürfen, und Verbindungen mit dem Recht `run` im Bereich Audit.

| Werkzeug           | Was es tut                                                                        | Recht  | REST unter `/api/v1/sites/{siteId}`               |
| ------------------ | --------------------------------------------------------------------------------- | ------ | ------------------------------------------------- |
| `index_now`        | `state` zeigt Schlüsseldatei und Tagesmenge, `addresses` die gemeldeten Adressen  | `read` | `GET /index-now`, `GET /index-now/addresses`      |
| `index_now_submit` | `check` prüft die Datei, `submit` meldet geänderte Seiten als Adressen oder Pfade | `run`  | `POST /index-now/check`, `POST /index-now/submit` |

- Nur Seiten der eigenen Website gehen hinaus. Eine fremde Adresse lehnt die ganze Meldung ab.
- 10.000 Adressen je Website in 24 Stunden sind möglich.
- Eine Adresse, die in den letzten zehn Minuten schon gemeldet wurde, wird ausgelassen und unter `skipped` gezählt.
- Die Adresse und den Inhalt der Schlüsseldatei sehen nur Personen und Programme, die auch melden dürfen.

## Wenn etwas nicht klappt

| `issue`       | Bedeutung                                                   | Nächster Schritt                                  |
| ------------- | ----------------------------------------------------------- | ------------------------------------------------- |
| `missing`     | Unter der Adresse liegt keine Datei, oder sie leitet weiter | Datei in das Hauptverzeichnis legen               |
| `different`   | Die Datei enthält etwas anderes als den Schlüssel           | Neu herunterladen und ersetzen                    |
| `unreachable` | Die Website hat nicht geantwortet                           | Später erneut prüfen                              |
| `refused`     | Die Suchmaschinen haben den Schlüssel abgelehnt             | Datei prüfen, dann erneut melden                  |
| `busy`        | Zu viele Meldungen in kurzer Zeit                           | Warten und seltener melden                        |
| `invalid`     | Die Suchmaschinen haben die Meldung nicht verstanden        | Adressen prüfen                                   |
| `unavailable` | Der Dienst war nicht erreichbar                             | Später erneut melden. Die Meldung zählt nicht mit |
