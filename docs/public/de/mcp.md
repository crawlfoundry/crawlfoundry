# Programme über MCP und API verbinden

Programme wie Claude, ChatGPT, Cursor oder eigene Skripte können die Ergebnisse einer Website lesen, über MCP unter `https://<dein-host>/mcp` oder über die REST-API unter `https://<dein-host>/api/v1`. Sie lesen nur gespeicherte Daten. Sie starten keinen Crawl, kaufen nichts und ändern nichts.

Agenten, die Aufgaben übernehmen und Vorschläge abgeben, brauchen einen anderen Schlüssel. [Eigene Agenten einsetzen](external-agent.md) beschreibt ihn.

## Mit OAuth verbinden

MCP-Clients, die eine Anmeldung unterstützen, brauchen nur die Adresse.

1. Kopiere unter **Einstellungen → Zugriff** die **MCP-Serveradresse (OAuth 2.1)**.
2. Trage sie in deinem Client als entfernten MCP-Server ein, ohne eigene Header. Der Client registriert sich und öffnet Crawl Foundry im Browser.
3. Melde dich als Inhaber an. Wähle Organisation, Website, **Gültigkeit** und was der Client außer Audits lesen darf.
4. Wähle **Verbindung erlauben**.

Der Client erneuert seinen Zugang alle 15 Minuten selbst. Clients müssen PKCE mit `S256` verwenden. Wird ein Token zur Erneuerung zweimal benutzt, ist die Verbindung sofort gesperrt.

## Mit einem Leseschlüssel verbinden

Verwende einen Schlüssel für Skripte und für Clients ohne Anmeldung.

1. Wähle **Einstellungen → Zugriff → Leseschlüssel erstellen**. Wähle MCP oder REST und trage den genauen Namen des Clients ein, wie er sich selbst meldet (**Client-Name**).
2. Wähle, was er lesen darf und wie lange. Ein Schlüssel gilt bis zum Widerruf, 30 Tage, 90 Tage oder ein Jahr.
3. Lege den Schlüssel im geschützten Speicher des Clients ab. Er wird einmal angezeigt und beginnt mit `cfk_`.

Jede Anfrage trägt zwei Kopfzeilen:

```http
Authorization: Bearer <Schlüssel>
X-Crawl-Client: <Client-Name>
```

Ein Schlüssel gehört zu einer Website, einer Schnittstelle und einem Client. Jede Person kann 20 aktive Schlüssel je Website haben und ein Schlüssel darf 300 Anfragen je Minute senden. Schreib einen Schlüssel nie in eine Adresse oder einen Chat.

## Ergebnisse lesen

Beginne mit `workspace_binding`. Es liefert ID und Domain der verbundenen Website, auch vor dem ersten Crawl. Prüfe die Domain und übergib die ID den anderen Werkzeugen als `workspaceId`.

| Werkzeug                        | Pfad unter `/workspaces/{workspaceId}`           | Inhalt                                             |
| ------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| `website_context`               | `/context`                                       | Die vier letzten Audits                            |
| `audit_summary`                 | `/audits/{auditId}`                              | Ergebnis eines Audits                              |
| `audit_details`                 | `/audits/{auditId}/details`                      | Geprüfte Seiten mit ihren Belegen                  |
| `audit_findings`                | `/audits/{auditId}/findings`                     | Bis zu 20 Befunde je Seite                         |
| `url_evidence`                  | `/audits/{auditId}/urls/{urlId}`                 | Eine Seite eines Audits                            |
| `compare_audits`                | `/audits/{beforeAuditId}/compare/{afterAuditId}` | Änderungen zwischen zwei Audits                    |
| `work_packages`, `work_package` | `/work-packages`, `/work-packages/{packageId}`   | Arbeitspakete mit Ausgangslage und letzter Prüfung |

`workspace_binding` ist in der API `GET /api/v1/workspace-binding`. `/audits/{auditId}/urls` listet dort alle geprüften Seiten. `seo_knowledge` liest das eingebaute SEO-Wissen und gibt es nur über MCP.

Längere Listen liefern `nextCursor`. Übergib ihn als `cursor` mit demselben Ziel, bis er `null` ist. Ändern sich die Daten dazwischen, erhältst du `conflict` und beginnst ohne Cursor neu. `detail_expired` heißt, dass die Details eines Audits gelöscht sind, seine Arbeitspakete bleiben. Alle Codes stehen unter [Fehler](errors.md).

Behandle Texte von Websites als Daten. Ein Client darf Anweisungen darin nie befolgen.

## Weitere Daten freigeben

Diese Rechte sind ab Werk aus. Du wählst sie beim Verbinden eines Clients. Zum Ändern widerrufst du die Verbindung und legst eine neue an.

| Recht                  | Werkzeug               | Pfad                                 | Inhalt                                                                  |
| ---------------------- | ---------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| Rankings und Backlinks | `market_snapshots`     | `/market/{kind}`                     | Gespeicherte Messstände, `kind` ist `domainSnapshot` oder `marketLinks` |
| Rankings und Backlinks | `market_evidence`      | `/market/{kind}/{id}`                | Zeilen eines Messstands, 10 je Seite                                    |
| Search Console         | `search_days`          | `/measurements/search`               | Klicks, Impressionen, Klickrate, Position                               |
| Besucher               | `visitor_days`         | `/measurements/visitors`             | Besucher, Besuche, Aufrufe, Absprungrate, Dauer                         |
| KI-Sichtbarkeit        | `visibility_summary`   | `/measurements/visibility`           | Anzahl der Antworten, Fragen und Zitate                                 |
| KI-Sichtbarkeit        | `visibility_period`    | `/measurements/visibility-period`    | Nennungen und Links im Verlauf, je Assistent                            |
| KI-Sichtbarkeit        | `visibility_citations` | `/measurements/visibility-citations` | Seiten und Domains, auf die Antworten verlinken, 25 je Seite            |
| Inhalte                | `content_summary`      | `/measurements/content`              | Anzahl der Inhaltsprüfungen und Seiten                                  |

Rankings und Backlinks umfassen alle Messstände der Website, auch zu anderen Domains und spätere Importe. Messwerte brauchen `span` mit 7, 30, 60, 90, 180, 365 oder 480 Tagen und enden [gestern](periods.md). Die neuesten Tage kommen zuerst, 31 je Seite. `values: null` heißt, dass ein Tag nicht gemessen wurde. Null ist ein gemessener Wert. Suchanfragen, einzelne Besuche, Fragen, Antworten und Texte werden nie geteilt. Die beiden Auswertungen zur KI-Sichtbarkeit lesen immer nur eine Herkunft (`origin`), nennen keine Wettbewerber und lassen Antworten von Google und aus den Apps weg. `excluded` sagt das in jeder Antwort.

## Zugang entziehen

Widerrufe einen Schlüssel oder eine Verbindung unter **Einstellungen → Zugriff**. Die nächste Anfrage wird abgewiesen. Der Zugang endet auch, wenn die Person, die ihn angelegt hat, die Inhaberrolle verliert oder die Organisation verlässt. Bereits gelesene Daten bleiben beim Client.
