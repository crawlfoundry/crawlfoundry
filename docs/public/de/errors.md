# Fehler

REST und MCP lehnen eine Anfrage mit einem der folgenden Codes ab. Verzweige auf `error`, nie auf `title`. Jede Antwort trägt `X-Request-Id`. Nenne diese ID oder ihre ersten acht Zeichen, wenn du ein Problem meldest. Mit `Accept: application/problem+json` erhältst du diesen Medientyp.

```json
{
  "type": "https://crawlfoundry.com/docs/errors#unavailable",
  "title": "Temporarily unavailable",
  "status": 503,
  "error": "unavailable",
  "requestId": "7f3a9c12-5d0e-4b8a-9a11-2f6c0f1e9b40",
  "retry": "later",
  "retryAfter": 30
}
```

`retry` sagt, wie es weitergeht. `no`: Dieselbe Anfrage scheitert wieder, ändere Eingabe oder Berechtigung. `now`: Es ist nichts passiert, wiederhole sie einmal. `later`: Warte `retryAfter` Sekunden, der Kopf `Retry-After` nennt denselben Wert. `reload`: Lies zuerst den aktuellen Stand und entscheide dann. `invalid_request` kann `fields` mit Pfad und Prüfcode jeder ungültigen Eingabe enthalten. Bei Programmen über eine Verbindung kann ein Feld zusätzlich `allowed` nennen: die Werte einer Auswahl oder die Namen der bekannten Felder, höchstens 20. Der gesendete Wert wird nie wiederholt. Ein Pflichtfeld, das fehlt, hat den Code `required`. `not_found` für eine Website nennt unter `allowed` die Websites der Verbindung, egal ob es die genannte anderswo gibt. Beim Code `ambiguous` nennt `matches` die Kennungen, die ein Begriff meinen kann. Wiederhole die Anfrage mit einer davon. `conflict` und `detail_expired` können einen `reason` nennen. `already_sent` heißt: Ein Kauf lässt sich nicht mehr abbrechen, weil die Anfrage schon beim Anbieter ist. Sie ist in Sekunden fertig, zusätzlich berechnet wird nichts. `sale_closed` heißt: Der Betreiber verkauft Antworten eines gewählten Anbieters gerade nicht. Es wurde nichts reserviert und nichts berechnet. Wähle einen anderen Anbieter oder versuche es später. `needs_purchase` heißt: Dieser Crawl kostet Geld, deshalb wurde nichts gestartet. Lass dir seine Vorschau zeigen und bestätige sie.

Käufe und Zeitpläne von Programmen nennen diese Gründe. In keinem dieser Fälle wurde etwas berechnet:

| `reason`           | Was passiert ist                                                                       | Was hilft                                                   |
| ------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `preview_expired`  | Der Preis der Vorschau gilt nicht mehr. Kommt mit `detail_expired`                     | Neue Vorschau holen und bestätigen                          |
| `preview_outdated` | Der Preis oder der Umfang hat sich seit der Vorschau geändert                          | Neue Vorschau holen und bestätigen                          |
| `already_bought`   | Dasselbe wurde seit der Vorschau gekauft oder ist unterwegs                            | Die Läufe ansehen. Eine neue Vorschau zeigt, was noch fehlt |
| `paused`           | Der Zeitplan ist pausiert, es ist kein Lauf gestartet                                  | Den Zeitplan zuerst fortsetzen                              |
| `ended`            | Der Zeitplan ist beendet, es ist kein Lauf gestartet                                   | Mit neuem Ende neu einrichten                               |
| `already_running`  | Ein Lauf dieses Zeitplans ist noch unterwegs, es ist kein weiterer gestartet           | Auf diesen Lauf warten                                      |
| `changed_since`    | Jemand hat den Zeitplan nach der gesendeten Fassung geändert, gespeichert wurde nichts | Den Zeitplan neu lesen und seine neue Fassung senden        |

`forbidden` und `limit_reached` können `watching` nennen, wenn ein Programm beobachtete Keywords oder Fragen ändert. `by: "schedule"` mit dem Namen unter `schedule`: Ein laufender bezahlter Zeitplan misst sie bei jedem Lauf, die Änderung braucht deshalb zusätzlich das Recht zu kaufen. Bei `limit_reached` sagt `room`, wie viele weitere die bestätigte Grenze je Lauf noch abdeckt. `by: "campaign"`: Eine freigegebene Kampagne misst sie noch. Geändert wurde nichts.

`not_shared` mit dem `reason` `consent_missing` heißt: Auf dieser Installation hat noch niemand erlaubt, dass Programme gekaufte Daten nutzen. Der Admin der Installation macht das unter **Admin-Bereich** → **Anbieter** im Fenster von DataForSEO, mit dem Haken [Verbundene Programme dürfen gekaufte Daten lesen und einkaufen](providers.md#verbundene-programme). Berechnet wurde nichts. Sende die Anfrage danach noch einmal.

Ein gescheiterter MCP-Werkzeugaufruf liefert `isError: true`, dieselben Felder in `structuredContent` und eine Zeile mit Hinweis. Ein abgelehnter Kauf, ein zu geringes Guthaben beim Anbieter oder eine Teillieferung sind Ergebnisse des Werkzeugs, keine Fehler.

| Code                  | Status | Wiederholen | Bedeutung                                                                                                                                                                                                                                              |
| --------------------- | ------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `invalid_request`     | 400    | no          | Die Eingabe passt nicht zum Schema.                                                                                                                                                                                                                    |
| `unauthorized`        | 401    | no          | Melde dich erneut an oder nutze einen gültigen Schlüssel.                                                                                                                                                                                              |
| `forbidden`           | 403    | no          | Rolle oder Schlüssel erlauben diese Aktion nicht.                                                                                                                                                                                                      |
| `not_found`           | 404    | no          | Das Ziel gibt es nicht oder du siehst es nicht. Unbekannte, fremde und gelöschte Ziele sehen gleich aus.                                                                                                                                               |
| `conflict`            | 409    | reload      | Der Stand hat sich seit dem Lesen geändert.                                                                                                                                                                                                            |
| `duplicate`           | 409    | no          | Ein eindeutiger Name oder Eintrag existiert schon. Wähle einen anderen.                                                                                                                                                                                |
| `limit_reached`       | 409    | no          | Eine Kapazität ist voll: Einträge, parallele Läufe oder ein Budget. Entferne Einträge oder erhöhe die Grenze.                                                                                                                                          |
| `spending_limit`      | 403    | no          | Du darfst diesen Betrag nicht vom Guthaben der Organisation ausgeben. Inhaber oder Admins können das erlauben.                                                                                                                                         |
| `not_shared`          | 403    | no          | Die Daten sind da, aber gekaufte Daten dürfen die App über diesen Schlüssel nicht verlassen. Sieh sie dort an.                                                                                                                                         |
| `mail_unavailable`    | 409    | no          | Diese Aktion verschickt eine E-Mail, aber es ist kein Mailserver eingerichtet.                                                                                                                                                                         |
| `rate_limited`        | 429    | later       | Zu viele Anfragen in kurzer Zeit. Sende dieselbe Anfrage nach `retryAfter` Sekunden erneut.                                                                                                                                                            |
| `quotes_open`         | 429    | later       | Zu viele unbestätigte Preisangebote sind offen. Sie verfallen nach wenigen Minuten.                                                                                                                                                                    |
| `detail_expired`      | 410    | no          | Es wird nicht mehr aufbewahrt oder ist abgelaufen: Details eines Audits oder ältere Werte, eine Preisvorschau, eine Anfrage zur Freigabe. Hol eine neue Vorschau oder beginne neu.                                                                     |
| `recovery_required`   | 503    | later       | Die Installation ist für eine Wiederherstellung oder ein Update gesperrt.                                                                                                                                                                              |
| `unavailable`         | 503    | later       | Ein für die Anfrage nötiger Dienst ist gerade nicht erreichbar.                                                                                                                                                                                        |
| `not_configured`      | 409    | no          | Für diese Daten ist hier keine Quelle eingerichtet oder sie ist abgeschaltet. Der Betreiber richtet sie unter **Admin-Bereich** → **Anbieter** ein. Mit `fields` fehlt hier nur dieser Wert, etwa `pdf` ohne Druckdienst. `allowed` nennt die übrigen. |
| `service_stopped`     | 503    | later       | Der Dienst für den Datenkauf läuft nicht. Der Betreiber startet ihn mit `cf.mjs start`.                                                                                                                                                                |
| `internal_error`      | 500    | now         | Ein Fehler im Programm. Er wurde unter der Anfrage-ID protokolliert.                                                                                                                                                                                   |
| `too_large`           | 413    | no          | Die Anfrage ist größer als erlaubt. Teile sie auf.                                                                                                                                                                                                     |
| `unsupported_version` | 400    | no          | Client- oder Protokollversion werden nicht unterstützt.                                                                                                                                                                                                |
