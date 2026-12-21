# Nutzung von Lieferantendaten freigeben

[English](../supplier-contract.md)

Der lokale Betreiber erfasst eine bereits vorliegende schriftliche Freigabe. Prüfe Lieferant, Konto und erlaubte Nutzung unabhängig. Bewahre das Original und ein Muster mit Eingabe, Verarbeitung, sichtbaren Feldern, Preis, Export, Speicherfrist und Empfänger in deinen privaten Unterlagen auf. Der Befehl prüft die Angaben und bildet die Prüfsumme der Datei. Ob die Vereinbarung echt ist und die Nutzung abdeckt, bleibt eine fachliche Prüfung.

Verwende die installierte CLI auf dem Betreiberrechner. Lege beide Eingaben außerhalb von Installation und Release-Paket ab. Als Nachweis dient eine reguläre Datei bis 16 MiB. Die CLI übergibt der Migrationsrolle nur deren SHA-256-Prüfsumme und die unten aufgeführten Angaben.

```sh
node cf.mjs approve-supplier --home "$HOME_DIR" --receipt "$APPROVAL" --confirm < scope.json
node cf.mjs revoke-supplier --home "$HOME_DIR" --grant "$APPROVAL_ID" --confirm
```

Der erste Befehl gibt Freigabe-ID und Ablaufzeit zurück. Bewahre die ID für einen Widerruf auf. Der zweite Befehl widerruft diese Freigabe. Beim erneuten Widerruf erscheint `revoked: false`. Es gibt keine automatische Verlängerung.

Verwende für `scope.json` ein flaches JSON-Objekt mit allen folgenden Feldern.

| Feld                            | Wert                                                                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `epoch`, `mode`                 | UUID der Installationsepoche und aktuelle Betriebsart                                                                                                                                                                                |
| `organizationId`, `workspaceId` | UUIDs von Quellorganisation und Workspace. Bei einem Connect-Verkauf in der Cloud die zahlende Organisation und einen Workspace mit dem Wert `null` angeben.                                                                         |
| `supplier`, `accountHash`       | `dataforseo` und der 64-stellige Kontofingerabdruck in hexadezimaler Kleinschreibung. Bei Markt- und Keywordkäufen gilt der `scope_key` des ursprünglichen Auftrags. Bei Connect gilt der geprüfte Login-Fingerabdruck der Kopplung. |
| `product`                       | Exaktes Produkt des Kaufs, etwa `domainSnapshot`, `marketLinks`, `keywordMetrics` oder `organic`                                                                                                                                     |
| `channel`, `recipient`          | Ein Kanal und die UUID des Empfängers gemäß der folgenden Zuordnung                                                                                                                                                                  |
| `reference`                     | Interne UUID der schriftlichen Vereinbarung. Bei Connect muss sie zur Kopplung passen.                                                                                                                                               |
| `expiresAt`                     | Künftiger UTC-Unix-Zeitpunkt in Millisekunden, höchstens 24 Stunden nach Freigabe                                                                                                                                                    |

Für `api` und `mcp` gilt die ID der konkreten Leseberechtigung, für `report` und `export` die Kunden-ID, für `reuse` der Zielworkspace und für `app` der ursprüngliche Workspace. Beim regulären Cloud-Guthaben ist die zahlende Organisation Empfänger. Für Connect müssen `connect` und `wallet` mit dem Produkt `keywordMetrics` einzeln für die gekoppelte Installation freigegeben sein. Beide Freigaben müssen zu derselben Vereinbarung und demselben Lieferantenkonto gehören.

Die Freigabe erzeugt weder Benutzerzugang noch Leserecht oder Ausgabenerlaubnis. Für den Zugriff gelten weiterhin der ursprüngliche Beleg und die Rechte des Lesers. Ablauf, Widerruf und eine neue Installationsepoche sperren nachfolgende lizenzpflichtige Zugriffe. Vorhandene Rechnungsbelege bleiben für den Abgleich verfügbar. Bereits ausgelieferte Kopien lassen sich durch den Widerruf nicht zurückholen.
