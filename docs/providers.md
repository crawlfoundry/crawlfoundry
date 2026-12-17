# Providers / Anbieter

## English

The installation operator connects external providers under **Settings → Instance → Providers**. Each provider opens in its own dialog. The settings apply to the whole installation and to every workspace.

| Provider                         | Stored                                                                                                | Used for                                                                                                                    | Free connection test                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| DataForSEO                       | API login, API password, enabled areas, daily and monthly limit, euro per US dollar                   | Keyword data, search results, rankings including local searches, domain analysis, backlinks, Google AI Overview and AI Mode | `GET /v3/appendix/user_data`                         |
| Autocomplete                     | Direct lookup or own gateway with token                                                               | Keyword suggestions                                                                                                         | One suggestion lookup                                |
| OpenAI, Google Gemini, Anthropic | API key, allowed models, monthly limit, euro per US dollar                                            | Prompts, Prompt Explorer, AI tracking                                                                                       | Model list                                           |
| Perplexity                       | API key, allowed models, monthly limit, euro per US dollar                                            | Prompts, Prompt Explorer, AI tracking                                                                                       | Empty request, refused before any answer is produced |
| OpenRouter                       | API key, allowed models with maker prefix such as `openai/gpt-5.2`, monthly limit, euro per US dollar | Prompts, Prompt Explorer, AI tracking, with Exa web search                                                                  | `GET /api/v1/key`                                    |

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

Saved settings apply at once in the application. Another application process picks them up within 10 seconds. The local supplier worker switches to the installation account within 15 seconds. Scheduled ranking checks price with the same account and pick up changes within 15 seconds. Autocomplete changes apply after the next restart. On a self-hosted installation a mounted provider file (`market-supplier.json`, `autocomplete.json`, `visibility.json`) stays the fallback while no setting exists for that provider. Local development no longer reads `dataforseo.json`. In production Docker the market service runs with the installation account whenever external providers are enabled and no `market-supplier.json` profile is selected. It receives only a key derived for provider settings (`secrets/providers-key`), opens nothing but the DataForSEO account and picks up a changed account within 10 seconds. A selected file profile keeps its own market service as before.

### OpenRouter

OpenRouter reaches models of many makers with one key. A model reached through OpenRouter counts as provider OpenRouter with its model name, for example `anthropic/claude-sonnet-5.5`. Each answer searches the web through Exa with up to five results. Every request carries a price cap of 5 US dollars per million prompt tokens and 20 per million answer tokens, so OpenRouter never routes to a dearer endpoint than the offer maximum of 0.12 US dollars allows. The cost OpenRouter reports for each answer becomes the receipt.

### Import from environment variables

Self-hosters can store the accounts from an `.env` file without typing them into the browser. The command reads `KEY=VALUE` lines from stdin, or with `--env` from its own environment, validates and seals them exactly like the operator view and saves them through the migration role. It prints only the provider name, "stored" and the limits, never a value.

```sh
corepack pnpm providers:import --daily-eur 10 --monthly-eur 50 --areas all < .env
```

| Option                                                        | Meaning                                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--daily-eur`, `--monthly-eur`                                | Required. DataForSEO gets both limits. Each AI provider gets the monthly limit.                                                |
| `--areas all` or a list of `keywords,domains,links,ai-search` | Required when DataForSEO is in the input.                                                                                      |
| `--eur-per-usd`                                               | Exchange rate, 0.92 when omitted.                                                                                              |
| `--replace`                                                   | Overwrites a provider that is already set. Without it, existing settings stay.                                                 |
| `--env`                                                       | Reads the names from the environment instead of stdin.                                                                         |
| `--production`                                                | Uses `CF_DB_HOST`, `CF_EPOCH` and the secrets in `CF_SECRET_DIR` of an installation instead of the local development database. |

Recognized names: `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY` and `PERPLEXITY_API_KEY`. Every AI provider starts with its standard model, which the operator view can change. Locally the import needs the running development installation. Its schema must include the migration `provider_openrouter.sql`, so after updating the code run `corepack pnpm dev:stop`, `corepack pnpm dev:update` and `corepack pnpm dev:local` once. Running processes apply the import within 10 to 15 seconds.

### Local searches

A keyword with a location in the DataForSEO format `City,Region,Country` (for example `Munich,Bavaria,Germany`) is measured in that place for search results and ranking checks. Keyword data stays national. Ranking campaigns still measure nationally.

### End of the result list

A search result or ranking order buys a depth of 10 or 100 positions. Google sometimes shows fewer results, for example 27 organic results on three pages. DataForSEO then crawls fewer pages than ordered and settles only those on the result request. When the result is successful, every crawled page is present, fewer pages were crawled than ordered and the settled amount is lower than the order amount, the list counts as checked to the ordered depth. The keyword is delivered completely, a keyword without an own result counts as **not found** to that depth, and the order is not partial. The lower settled amount is booked as the actual provider cost. A result without this proof (an aborted crawl, an error, fewer results on a full set of pages or an amount that does not drop) stays a partial delivery that proves only the positions it lists. Orders for 10 positions crawl a single page and never prove an early end.

### Adding a DataForSEO product

Describe the endpoint, its prices and its path in `packages/core/src/providers/dataforseo-products.ts` and its price calculation in `packages/core/src/pricing.ts`. The installation profile, the per-workspace grant, the limits and the receipts apply to the new product without further changes.

## Deutsch

Der Betreiber der Installation verbindet externe Anbieter unter **Einstellungen → Instanz → Anbieter**. Jeder Anbieter öffnet sich in einem eigenen Dialog. Die Angaben gelten für die ganze Installation und alle Workspaces.

| Anbieter                         | Gespeichert                                                                                               | Wofür                                                                                                        | Kostenloser Verbindungstest                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| DataForSEO                       | API-Login, API-Passwort, freigegebene Bereiche, Tages- und Monatslimit, Euro je US-Dollar                 | Keyword-Daten, Suchergebnisse, Rankings auch lokal, Domainanalyse, Backlinks, Google AI Overview und AI Mode | `GET /v3/appendix/user_data`                        |
| Autovervollständigung            | Direkter Abruf oder eigenes Gateway mit Token                                                             | Keyword-Vorschläge                                                                                           | Eine Vorschlagsabfrage                              |
| OpenAI, Google Gemini, Anthropic | API-Schlüssel, erlaubte Modelle, Monatslimit, Euro je US-Dollar                                           | Prompts, Prompt Explorer, KI-Tracking                                                                        | Modellliste                                         |
| Perplexity                       | API-Schlüssel, erlaubte Modelle, Monatslimit, Euro je US-Dollar                                           | Prompts, Prompt Explorer, KI-Tracking                                                                        | Leere Anfrage, die vor jeder Antwort abgelehnt wird |
| OpenRouter                       | API-Schlüssel, erlaubte Modelle mit Herstellerpräfix wie `openai/gpt-5.2`, Monatslimit, Euro je US-Dollar | Prompts, Prompt Explorer, KI-Tracking, mit Exa-Websuche                                                      | `GET /api/v1/key`                                   |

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

Gespeicherte Angaben gelten in der Anwendung sofort. Ein weiterer Anwendungsprozess übernimmt sie innerhalb von 10 Sekunden. Der lokale Lieferanten-Worker wechselt innerhalb von 15 Sekunden auf das Installationskonto. Geplante Ranking-Prüfungen rechnen mit demselben Konto und übernehmen Änderungen innerhalb von 15 Sekunden. Änderungen der Autovervollständigung gelten nach dem nächsten Neustart. Im Eigenbetrieb bleibt eine eingebundene Anbieterdatei (`market-supplier.json`, `autocomplete.json`, `visibility.json`) Rückfall, solange für diesen Anbieter nichts gespeichert ist. Die lokale Entwicklung liest `dataforseo.json` nicht mehr. Im Produktions-Docker läuft der Marktdienst mit dem Installationskonto, sobald externe Anbieter aktiv sind und kein Profil `market-supplier.json` gewählt ist. Er erhält nur einen für Anbietereinstellungen abgeleiteten Schlüssel (`secrets/providers-key`), öffnet ausschließlich das DataForSEO-Konto und übernimmt ein geändertes Konto innerhalb von 10 Sekunden. Ein gewähltes Dateiprofil behält wie bisher seinen eigenen Marktdienst.

### OpenRouter

OpenRouter erreicht Modelle vieler Hersteller mit einem Schlüssel. Ein Modell über OpenRouter zählt als Anbieter OpenRouter mit seinem Modellnamen, zum Beispiel `anthropic/claude-sonnet-5.5`. Jede Antwort sucht über Exa mit bis zu fünf Ergebnissen im Web. Jede Anfrage trägt eine Preisgrenze von 5 US-Dollar je Million Prompt-Tokens und 20 je Million Antwort-Tokens. OpenRouter leitet daher nie an einen teureren Endpunkt weiter, als der Höchstbetrag des Angebots von 0,12 US-Dollar erlaubt. Die Kosten, die OpenRouter je Antwort meldet, werden zum Beleg.

### Import aus Umgebungsvariablen

Selbstbetreiber können die Zugänge aus einer `.env`-Datei speichern, ohne sie im Browser einzutippen. Der Befehl liest `KEY=VALUE`-Zeilen von stdin oder mit `--env` aus seiner eigenen Umgebung, prüft und versiegelt sie genau wie die Betreiberansicht und speichert sie über die Migrationsrolle. Er gibt nur den Anbieternamen, „stored“ und die Limits aus, nie einen Wert.

```sh
corepack pnpm providers:import --daily-eur 10 --monthly-eur 50 --areas all < .env
```

| Option                                                               | Bedeutung                                                                                                                         |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `--daily-eur`, `--monthly-eur`                                       | Pflicht. DataForSEO erhält beide Limits. Jeder KI-Anbieter erhält das Monatslimit.                                                |
| `--areas all` oder eine Liste aus `keywords,domains,links,ai-search` | Pflicht, wenn DataForSEO in der Eingabe steht.                                                                                    |
| `--eur-per-usd`                                                      | Wechselkurs, ohne Angabe 0,92.                                                                                                    |
| `--replace`                                                          | Überschreibt einen schon eingerichteten Anbieter. Ohne die Option bleiben vorhandene Angaben.                                     |
| `--env`                                                              | Liest die Namen aus der Umgebung statt von stdin.                                                                                 |
| `--production`                                                       | Nutzt `CF_DB_HOST`, `CF_EPOCH` und die Geheimnisse in `CF_SECRET_DIR` einer Installation statt der lokalen Entwicklungsdatenbank. |

Erkannte Namen: `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` oder `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY` und `PERPLEXITY_API_KEY`. Jeder KI-Anbieter startet mit seinem Standardmodell, das die Betreiberansicht ändern kann. Lokal braucht der Import die laufende Entwicklungsinstallation. Ihr Schema muss die Migration `provider_openrouter.sql` enthalten, also nach dem Code-Update einmal `corepack pnpm dev:stop`, `corepack pnpm dev:update` und `corepack pnpm dev:local` ausführen. Laufende Prozesse übernehmen den Import innerhalb von 10 bis 15 Sekunden.

### Lokale Suchen

Ein Keyword mit einem Ort im DataForSEO-Format `Stadt,Region,Land` (zum Beispiel `Munich,Bavaria,Germany`) wird für Suchergebnisse und Ranking-Prüfungen an diesem Ort gemessen. Keyword-Daten bleiben national. Ranking-Kampagnen messen weiterhin national.

### Ende der Ergebnisliste

Ein Auftrag für Suchergebnisse oder Rankings kauft eine Tiefe von 10 oder 100 Positionen. Google zeigt manchmal weniger Ergebnisse, zum Beispiel 27 organische Treffer auf drei Seiten. DataForSEO ruft dann weniger Seiten ab als bestellt und rechnet beim Abholen nur diese ab. Ist das Ergebnis erfolgreich, liegt jede abgerufene Seite vor, wurden weniger Seiten abgerufen als bestellt und ist der abgerechnete Betrag niedriger als der Auftragsbetrag, gilt die Liste als bis zur bestellten Tiefe geprüft. Das Keyword ist vollständig geliefert, ein Keyword ohne eigenen Treffer zählt bis zu dieser Tiefe als **nicht gefunden**, und der Auftrag ist nicht teilweise. Der niedrigere abgerechnete Betrag wird als tatsächliche Anbieterkosten verbucht. Ein Ergebnis ohne diesen Beleg (abgebrochener Abruf, Fehler, weniger Treffer auf allen bestellten Seiten oder ein Betrag, der nicht sinkt) bleibt eine Teillieferung und belegt nur die Positionen, die es enthält. Aufträge für 10 Positionen rufen eine einzige Seite ab und belegen nie ein vorzeitiges Ende.

### Neues DataForSEO-Produkt

Beschreibe Endpunkt, Preise und Pfad in `packages/core/src/providers/dataforseo-products.ts` und die Preisberechnung in `packages/core/src/pricing.ts`. Installationsprofil, Freigabe je Workspace, Limits und Belege gelten dann ohne weitere Änderungen.
