# Providers / Anbieter

## English

The installation operator connects external providers under **Settings → Instance → Providers**. Each provider opens in its own dialog. The settings apply to the whole installation and to every workspace.

| Provider                         | Stored                                                                              | Used for                                                                                                                    | Free connection test                                 |
| -------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| DataForSEO                       | API login, API password, enabled areas, daily and monthly limit, euro per US dollar | Keyword data, search results, rankings including local searches, domain analysis, backlinks, Google AI Overview and AI Mode | `GET /v3/appendix/user_data`                         |
| Autocomplete                     | Direct lookup or own gateway with token                                             | Keyword suggestions                                                                                                         | One suggestion lookup                                |
| OpenAI, Google Gemini, Anthropic | API key, allowed models, monthly limit, euro per US dollar                          | Prompts, Prompt Explorer, AI tracking                                                                                       | Model list                                           |
| Perplexity                       | API key, allowed models, monthly limit, euro per US dollar                          | Prompts, Prompt Explorer, AI tracking                                                                                       | Empty request, refused before any answer is produced |

### Security

- The application seals each password, key and token with the installation key (`connectionKey`, the same AES-256-GCM sealing as mail and website sources). The database stores only the sealed value in `app.provider_setting`. Only `cf_migrate` reads the table. The application and worker roles call `app.provider_runtime()`, which returns sealed values to the processes that hold the key. The application already held DataForSEO credentials in memory before this change, so the trust boundary is unchanged.
- No browser, API client, log line or system event receives a secret. The operator view shows **Stored ··1234** with at most the last four characters of a secret of 16 or more characters.
- Only the installation operator reads, saves, tests or removes a provider. Organization owners, members and API keys receive 403. A changed DataForSEO login or gateway address requires the secret again.

### Money and limits

- The operator's own accounts pay the providers. Self-hosted purchases charge no wallet (`customerAmount` with factor 0 in `pricing.ts`). Every purchase still shows its maximum and its actual cost in euro cents as a receipt.
- The DataForSEO daily and monthly limits cover all workspaces together. Keyword orders, market orders and AI search answers count towards them. A database lock serializes admissions, so two concurrent purchases never pass the limit together. A limit of 0 blocks every paid request.
- AI providers reserve the maximum of each request before it is sent and record the actual cost afterwards. A retried request is never reserved twice.
- Changing only a limit keeps open quotes and schedules valid. Changing the login, exchange rate or enabled areas starts a new price version, so older quotes and approvals no longer buy.

### Effect

Saved settings apply at once in the application. Another application process picks them up within 10 seconds. The local supplier worker switches to the installation account within 15 seconds. Autocomplete changes apply after the next restart. A provider configuration file (`dataforseo.json`, `autocomplete.json`, `visibility.json`) stays the fallback while no setting exists for that provider. The production Docker market service still reads its file profile.

### Local searches

A keyword with a location in the DataForSEO format `City,Region,Country` (for example `Munich,Bavaria,Germany`) is measured in that place for search results and ranking checks. Keyword data stays national. Ranking campaigns still measure nationally.

### Adding a DataForSEO product

Describe the endpoint, its prices and its path in `packages/core/src/providers/dataforseo-products.ts` and its price calculation in `packages/core/src/pricing.ts`. The installation profile, the per-workspace grant, the limits and the receipts apply to the new product without further changes.

## Deutsch

Der Betreiber der Installation verbindet externe Anbieter unter **Einstellungen → Instanz → Anbieter**. Jeder Anbieter öffnet sich in einem eigenen Dialog. Die Angaben gelten für die ganze Installation und alle Workspaces.

| Anbieter                         | Gespeichert                                                                               | Wofür                                                                                                        | Kostenloser Verbindungstest                         |
| -------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| DataForSEO                       | API-Login, API-Passwort, freigegebene Bereiche, Tages- und Monatslimit, Euro je US-Dollar | Keyword-Daten, Suchergebnisse, Rankings auch lokal, Domainanalyse, Backlinks, Google AI Overview und AI Mode | `GET /v3/appendix/user_data`                        |
| Autovervollständigung            | Direkter Abruf oder eigenes Gateway mit Token                                             | Keyword-Vorschläge                                                                                           | Eine Vorschlagsabfrage                              |
| OpenAI, Google Gemini, Anthropic | API-Schlüssel, erlaubte Modelle, Monatslimit, Euro je US-Dollar                           | Prompts, Prompt Explorer, KI-Tracking                                                                        | Modellliste                                         |
| Perplexity                       | API-Schlüssel, erlaubte Modelle, Monatslimit, Euro je US-Dollar                           | Prompts, Prompt Explorer, KI-Tracking                                                                        | Leere Anfrage, die vor jeder Antwort abgelehnt wird |

### Sicherheit

- Die Anwendung versiegelt jedes Passwort, jeden Schlüssel und jedes Token mit dem Installationsschlüssel (`connectionKey`, dieselbe AES-256-GCM-Versiegelung wie bei Mail und Website-Quellen). Die Datenbank speichert in `app.provider_setting` nur den versiegelten Wert. Nur `cf_migrate` liest die Tabelle. Anwendung und Worker rufen `app.provider_runtime()` auf und erhalten die versiegelten Werte nur in den Prozessen, die den Schlüssel halten. Die Anwendung hielt DataForSEO-Zugangsdaten schon vorher im Speicher. Die Vertrauensgrenze bleibt also gleich.
- Kein Browser, kein API-Client, keine Logzeile und kein Systemereignis erhält ein Geheimnis. Die Betreiberansicht zeigt **Hinterlegt ··1234** mit höchstens den letzten vier Zeichen eines Geheimnisses ab 16 Zeichen.
- Nur der Betreiber der Installation liest, speichert, testet oder entfernt einen Anbieter. Inhaber von Organisationen, Mitglieder und API-Schlüssel erhalten 403. Ein geänderter DataForSEO-Login oder eine geänderte Gateway-Adresse verlangt das Geheimnis erneut.

### Geld und Limits

- Die eigenen Konten des Betreibers bezahlen die Anbieter. Käufe im Eigenbetrieb belasten kein Guthaben (`customerAmount` mit Faktor 0 in `pricing.ts`). Jeder Kauf zeigt trotzdem Höchstbetrag und tatsächliche Kosten in Eurocent als Beleg.
- Tages- und Monatslimit von DataForSEO gelten für alle Workspaces zusammen. Keyword-Aufträge, Marktaufträge und KI-Suchantworten zählen dazu. Eine Datenbanksperre reiht Freigaben hintereinander, damit zwei gleichzeitige Käufe das Limit nie gemeinsam überschreiten. Ein Limit von 0 sperrt jeden kostenpflichtigen Abruf.
- KI-Anbieter reservieren den Höchstbetrag jeder Anfrage vor dem Senden und verbuchen danach die tatsächlichen Kosten. Eine wiederholte Anfrage wird nie doppelt reserviert.
- Ein geändertes Limit lässt offene Angebote und Zeitpläne gültig. Ein geänderter Login, Kurs oder Bereich startet eine neue Preisversion. Ältere Angebote und Freigaben kaufen dann nicht mehr.

### Wirkung

Gespeicherte Angaben gelten in der Anwendung sofort. Ein weiterer Anwendungsprozess übernimmt sie innerhalb von 10 Sekunden. Der lokale Lieferanten-Worker wechselt innerhalb von 15 Sekunden auf das Installationskonto. Änderungen der Autovervollständigung gelten nach dem nächsten Neustart. Eine Anbieterdatei (`dataforseo.json`, `autocomplete.json`, `visibility.json`) bleibt Rückfall, solange für diesen Anbieter nichts gespeichert ist. Der Marktdienst im Produktions-Docker liest weiterhin sein Dateiprofil.

### Lokale Suchen

Ein Keyword mit einem Ort im DataForSEO-Format `Stadt,Region,Land` (zum Beispiel `Munich,Bavaria,Germany`) wird für Suchergebnisse und Ranking-Prüfungen an diesem Ort gemessen. Keyword-Daten bleiben national. Ranking-Kampagnen messen weiterhin national.

### Neues DataForSEO-Produkt

Beschreibe Endpunkt, Preise und Pfad in `packages/core/src/providers/dataforseo-products.ts` und die Preisberechnung in `packages/core/src/pricing.ts`. Installationsprofil, Freigabe je Workspace, Limits und Belege gelten dann ohne weitere Änderungen.
