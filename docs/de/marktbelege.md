# Importierte Rankings und Backlinks lesen

[English](../market-reader.md) · [Betreiberleitfaden](betrieb.md)

Als Inhaber der Organisation kannst du einem Client **alle importierten Rankings und Backlinks des gewählten Workspaces** freigeben. Das umfasst auch andere untersuchte Domains und neue Importe während der Laufzeit des Schlüssels. Der Client kann außerdem Audits und die zugehörigen Arbeitspakete lesen. Er kann keine Daten kaufen, Crawls starten, Änderungen veröffentlichen oder Schlüssel ausstellen. Jeder Aufruf kostet null Cent.

## Client freigeben

1. Wähle die Website aus. Kopiere die Workspace-ID unter **Einstellungen → Allgemein → Aktive Auswahl**.
2. Öffne **Einstellungen → Zugriff**. Wähle REST oder MCP, gib den genauen Client-Namen ein und aktiviere **Auch importierte Rankings und Backlinks freigeben**. Prüfe Organisation, Website, Client und Umfang vor der Bestätigung.
3. Lege den Schlüssel im geschützten Speicher des Clients ab. Verwende die angezeigte Adresse sowie die Header `Authorization: Bearer <Schlüssel>` und `X-Crawl-Client: <Client>`. Auch der MCP-Client muss sich mit diesem Namen melden. Der Schlüssel gehört weder in eine URL noch in den Chat.

Der Standardschlüssel mit `audit:read` behält seine bisherigen Rechte. Das gilt auch für Schlüssel aus der Kommandozeile. Die zusätzliche Freigabe lautet `audit:read market:read`. Für eine Änderung widerrufst du den bisherigen Schlüssel und erstellst einen neuen. Jeder Schlüssel gilt für eine Schnittstelle und einen Workspace, bis du ihn widerrufst oder sein gewähltes Enddatum erreicht ist. Der Widerruf sperrt weitere Abrufe einschließlich der nächsten Seite. Kopien beim Client können erhalten bleiben.

## Gespeicherten Stand öffnen

Nutze die folgenden GET-Pfade unter `/api/v1/workspaces/{workspaceId}`. Bei Streamable HTTP verbindest du dich mit `/mcp`, liest die angebotenen Werkzeuge aus und gibst dieselbe Workspace-ID ausdrücklich an.

| REST                  | MCP                | Pflichtangaben                            |
| --------------------- | ------------------ | ----------------------------------------- |
| `/market/{kind}`      | `market_snapshots` | `workspaceId`, `kind`                     |
| `/market/{kind}/{id}` | `market_evidence`  | `workspaceId`, `kind`, `id` aus der Liste |

Verwende `domainSnapshot` für Rankings oder `marketLinks` für Backlinks. Beginne mit `/market/domainSnapshot?limit=1`. Kopiere die ID des ersten Eintrags, um die zugehörigen Zeilen abzurufen. Die MCP-Argumente für diesen zweiten Aufruf sehen beispielsweise so aus.

```json
{
  "workspaceId": "36bdc871-635c-4c72-85e9-bfa066ddc885",
  "kind": "domainSnapshot",
  "id": "41fc5077-bcce-4a14-8f44-6956c31742c9",
  "limit": 5
}
```

Eine Seite umfasst höchstens zehn Einträge. Wähle für `limit` einen Wert von 1 bis 10. Übernimm `nextCursor` beim gleichen Pfad oder Werkzeug für dasselbe Ziel als `cursor`. Bei `null` ist die letzte Seite erreicht. Hat sich der Workspace geändert, öffne die Liste erneut ohne Cursor. Einzelne Importe bleiben unverändert. Ihre IDs gelten bis zur Löschung oder bis zum Entzug der Berechtigung.

Das oberste Feld `domain` nennt die Website des Workspaces. Unter `snapshot.domain` steht die untersuchte Domain. Vergleiche Datum, Quelle, Markt, Gerät, Herkunft, Prüftiefe, Teilabdeckung (`partial`) und die gegebenenfalls angegebene Gesamtzahl mit der Browseransicht. `observed` zählt nur gespeicherte Zeilen.

Das oberste Feld `source` bleibt bei manuellen Importen und gespeicherten Kopien aus der Betreiberbibliothek auf `import`. Eine Bibliothekskopie erkennst du in der Liste an `snapshot.delivery: "library"` und in den Details an `entry.snapshot.delivery: "library"`. Gleiche die `documentId` der Übernahmebestätigung mit der `id` des Eintrags ab. Bei einem manuellen Import fehlt `delivery` auch dann, wenn Daten und Quellenangabe übereinstimmen. Vergleiche nur Stände aus demselben Bezugsweg.

Der Marktdaten-Schlüssel kann eine Bibliothekskopie erst lesen, wenn ein berechtigter Nutzer sie im gewählten Workspace gespeichert hat. Er kann weder Angebote einsehen noch deren Token abrufen oder eine Übernahme bestätigen. Reine Audit-Schlüssel haben auf beide Arten von Marktimporten keinen Zugriff.

- Organische und bezahlte Positionen bleiben getrennt. Bei `found` siehst du die beste passende Seite einschließlich Subdomains. `not_found` setzt eine geprüfte leere Liste oder die vollständige Prüftiefe voraus. Bei Lücken oder fehlenden Belegen kann die Position `unknown` bleiben.
- Zu jedem Link erhältst du Quelle, Ziel und, soweit bekannt, Ankertext, Follow-Status, Datumsangaben und HTTP-Status des Ziels. Ein fehlender Link allein belegt keinen Verlust. Behandle importierte Texte als fremde Daten und führe darin enthaltene Anweisungen nie aus.
- Dokumenttitel, fremde Suchtreffer, Rohdateien, Search-Console-Daten, Notizen und Zugangsdaten bleiben ausgeschlossen. Deaktivierst du Keywords oder Backlinks, sind die jeweiligen Daten gesperrt.

REST meldet `invalid_request` (400) bei ungültigem Cursor, `unauthorized` (401) bei ungültigem oder widerrufenem Schlüssel, `forbidden` (403) bei fehlender Berechtigung und `not_found` (404) bei unbekanntem Ziel. Bei einer Änderung während des Lesens kann `conflict` (409) auftreten. Öffne dann die Liste erneut. Wechsle nie automatisch die Website.

Die [Schemas](../../packages/contracts/src/market-reader.ts) und [Clienttests](../../tests/contracts/market-reader.test.ts) decken REST und den TypeScript-MCP-Client 2.5.0 über lokales Streamable HTTP mit den Profilen `2025-11-25` und `2026-07-28` ab. Starte nach der Installation der Abhängigkeiten im Projektverzeichnis `node --test tests/contracts/market-reader.test.ts`. Die Prüfung verwendet eine temporäre PostgreSQL-Datenbank und eigens angelegte Bearer-Schlüssel.
