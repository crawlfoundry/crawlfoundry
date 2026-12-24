# Optional data sources

## Connect

The first Connect profile permanently binds this installation to one side. Stop any running agent. Confirm once with `node cf.mjs providers --home DIR --confirm < PRIVATE_FILE`. Disabling the profile removes its credentials. The installation stays on its original Connect side and cannot use a direct market account.

Use the matching installer with an active installation and a separate, operator-reviewed HTTPS profile for each side. Store the profile at `DIR/connect.json` with mode 0600. The private selection on standard input is `{"connect":{"side":"local","id":"PROFILE_UUID","organizationId":"ORGANIZATION_UUID"}}` for the local app and worker. Use `cloud` and the Cloud payer organization on the dedicated relay. Replace both UUIDs. The profile format and prerequisites are in `docs/connect.md` in the source distribution.

Remove any saved market account before activation. Omit `external`, `google` and `marketSupplier`. Reconcile open purchases and revoke the grants before switching or disabling. The installer stores a private copy under `DIR/secrets`. Protect the original separately. The command replaces all optional sources.

## Other sources

For web suggestions, use `node cf.mjs autocomplete --home DIR --direct google-web`. Run `node cf.mjs autocomplete --home DIR --disable` to stop suggestions alone. This preserves other configured sources. An existing gateway must be disabled before switching to direct suggestions. Use `status` to check `services.suggestions`. If the service fails to start, correct the fault and run `start` again. The full `providers` command below replaces the entire selection.

The default installation does not load provider credentials. Use the controller matching your installation. Create a private UTF-8 JSON file outside the repository and web root, accessible only to the operator. Supply it on standard input. Each invocation replaces the entire selection.

```sh
node cf.mjs providers --home DIR < PRIVATE_FILE
node cf.mjs status --home DIR
node cf.mjs providers --home DIR --disable
```

| JSON field         | Effect                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"external": true` | Lets the app use the HTTPS adapters for Umami, Matomo, Plausible and Cloudflare. Configure each connection in its website.                                                                                                                      |
| `"google"`         | Requires `external`. Supply an object with the OAuth web client’s `clientId`, `clientSecret` and boolean `testing` flag. This enables Search Console and Google Analytics 4.                                                                    |
| `"autocomplete"`   | Choose `{"direct":"google-web"}` for direct HTTPS web suggestions or an object with `address` (public HTTPS origin without a path or trailing slash) and `token` (32–4096 printable non-space ASCII characters) for a gateway at `/v1/suggest`. |

For purchased SEO data enable `"external":true` and `"marketSupplier":true` in the complete selection. Put the DataForSEO profile (guide `market-supplier.md` in the supplied `docs` folder) in `DIR/market-supplier.json` (UTF-8, mode 0600, up to 16 KiB). Confirm storage rights and verify rates before use.

- Set `provider` to `dataforseo`. The direct profile takes the API login and password. It uses fixed API endpoints. The legacy bearer setup only applies to existing gateways.
- Bind the account to a customer, organization, workspace and grant. Choose `domainSnapshot`, `marketLinks` or `keywords` and set tariff validity, exchange rate and daily budget.
- Only the app and the dedicated market worker mount the copy. Check `services.market` in `status`. If startup fails, correct the settings and run `start` again. Keep the database running and settle outstanding orders before replacing or disabling the provider selection.

For licensed on-demand reads, set both `external` and `marketLibrary` to true. A private grant may replace or supplement `bodies` with a `gateway` object containing the HTTPS origin, a dedicated bearer credential, allowed kinds and `maximumCents: 0`. Use a source with no per-request fees and permanent storage rights. Each module requires confirmation.

For an offline catalogue, put a private UTF-8 array in `DIR/market-library.json` (mode 0600, up to 32 MiB) and include `"marketLibrary":true` in the complete setting. The controller checks each publication and mounts a private copy for the app. No outbound network is added by this option. Each entry contains `grantId`, `organizationId`, `workspaceId`, `customerId` (UUIDs), `keepCopy:true`, `expiresAt` (UTC milliseconds) and `bodies` (one or more domainSnapshot or marketLinks objects). Only use grants that allow permanent storage for the website. Expiry stops new imports. Previously stored copies and your source file remain. Include all other required options when replacing the selection.

For web suggestions alone, use `{"autocomplete":{"direct":"google-web"}}`. After the user confirms, a dedicated worker sends the phrase, country and language to `suggestqueries.google.com` on a cache miss or refresh. No Google account is required. A gateway can also serve YouTube, shopping, news and image suggestions. The worker never switches sources. To withdraw autocomplete, reapply the remaining selection without this field. Use `--disable` only to withdraw all optional services managed by this command.

For analytics alone, use `{"external":true}`. Omit unused fields. Never pass credentials as command arguments, environment variables or URLs. The controller places separate read-only files in the installation’s private secrets directory. The regular worker does not receive these files. If the app is running, the controller restarts affected services. Otherwise use `start` when ready. An update keeps the selection. A restore starts without it. After reconciliation, configure services again and reconnect accounts.

For Google, register the exact redirect URI printed by the controller. Use the installation origin including its port and `/api/v1/google/callback`. The generated Nginx snippet must be active in the matching server. Preserve the original Host, Origin and cookies. Keep the callback URL out of all access and error logs, including any upstream logging service. Check the actual OAuth consent screen and testing status in Google’s project. A testing grant may expire early. The flag only describes your configuration.

# Optionale Datenquellen

Aktiviere Webvorschläge mit `node cf.mjs autocomplete --home DIR --direct google-web`. Mit `node cf.mjs autocomplete --home DIR --disable` schaltest du nur Vorschläge ab. Alle anderen eingerichteten Quellen bleiben erhalten. Ein bestehendes Gateway musst du vor dem Wechsel zur direkten Abfrage abschalten. Prüfe `services.suggestions` über `status`. Bei einem Startfehler behebe die Ursache und wiederhole `start`. Der folgende Befehl `providers` ersetzt die gesamte Auswahl.

Die Standardinstallation lädt keine Zugangsdaten für externe Dienste. Verwende den Controller der installierten Version. Lege eine private UTF-8-Datei im JSON-Format außerhalb des Repositorys und des Webverzeichnisses an. Nur der Betreiber darf die Datei lesen. Übergib sie wie oben gezeigt über die Standardeingabe. Jeder Aufruf ersetzt die gesamte Auswahl.

| JSON-Feld          | Wirkung                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"external": true` | Erlaubt der App die HTTPS-Anbindung von Umami, Matomo, Plausible und Cloudflare. Richte jede Verbindung bei der jeweiligen Website ein.                                                                                                                                         |
| `"google"`         | Erfordert `external`. Übergib ein Objekt mit `clientId`, `clientSecret` des OAuth-Webclients und `testing` als Wahrheitswert. Damit stehen Search Console und Google Analytics 4 zur Verfügung.                                                                                 |
| `"autocomplete"`   | Wähle `{"direct":"google-web"}` für direkte Webvorschläge über HTTPS. Für ein Gateway mit `/v1/suggest` übergib ein Objekt mit `address` (öffentliche HTTPS-Adresse ohne Pfad oder abschließenden Schrägstrich) und `token` (32–4096 druckbare ASCII-Zeichen ohne Leerzeichen). |

Für reine Webvorschläge genügt `{"autocomplete":{"direct":"google-web"}}`. Nach der Bestätigung sendet ein eigener Worker Suchbegriff, Land und Sprache an `suggestqueries.google.com`, falls kein Ergebnis vorliegt oder der Nutzer es aktualisiert. Ein Google-Konto ist dafür nicht nötig. Über ein Gateway sind auch Vorschläge für YouTube, Shopping, Nachrichten und Bilder möglich. Der Worker wechselt die Quelle nie automatisch. Schalte Autocomplete ab, indem du die übrige Auswahl ohne dieses Feld erneut übergibst. `--disable` deaktiviert alle optionalen Dienste dieses Befehls.

Für die reine Analyse genügt `{"external":true}`. Lass ungenutzte Felder weg. Übergib Zugangsdaten niemals als Befehlsargumente, Umgebungsvariablen oder in URLs. Der Controller legt im geschützten Verzeichnis für Zugangsdaten getrennte, schreibgeschützte Dateien an. Der reguläre Worker erhält diese Dateien nicht. Läuft die App, startet der Controller die betroffenen Dienste neu. Andernfalls verwende bei Bedarf `start`. Ein Update erhält die Auswahl. Eine Wiederherstellung beginnt ohne sie. Richte die Dienste nach dem Abgleich erneut ein und verbinde die Konten neu.

Registriere bei Google genau die ausgegebene Rückleitungsadresse mit dem Port der Installation und `/api/v1/google/callback`. Bei Nginx muss die erzeugte Konfiguration im passenden Server aktiv sein. Host, Origin und Cookies müssen unverändert ankommen. Schließe die Rückleitungsadresse aus Zugriffs- und Fehlerprotokollen aus, auch bei vorgeschalteten Diensten. Prüfe den tatsächlichen Zustimmungsbildschirm und Teststatus im Google-Projekt. Zugriffe im Testbetrieb können früh ablaufen. Das Feld `testing` beschreibt nur deine Einstellung.

Für eingekaufte SEO-Daten aktiviere `"external":true` und `"marketSupplier":true` in der vollständigen Auswahl. Lege das DataForSEO-Profil (Anleitung `market-supplier.md` im mitgelieferten Ordner `docs`) in `DIR/market-supplier.json` ab (UTF-8, Modus 0600, höchstens 16 KiB). Prüfe vorab Speicherrechte und Preise.

- Setze `provider` auf `dataforseo`. Die direkte Anbindung nutzt den API-Login und das API-Passwort an festen Endpunkten. Ein Bearer-Token gehört ausschließlich zur bisherigen Gateway-Anbindung.
- Binde das Konto an Kunde, Organisation, Workspace und Freigabe. Aktiviere `domainSnapshot`, `marketLinks` oder `keywords` und lege Tarifgültigkeit, Wechselkurs und Tagesbudget fest.
- Nur die App und der separate Marktdienst erhalten die Kopie. Prüfe `services.market` über `status`. Bei Startfehlern korrigiere die Einstellungen und wiederhole `start`. Lass die Datenbank laufen und kläre offene Aufträge vor dem Wechsel oder Abschalten der Quellen.

Für lizenzierte Abrufe auf Anfrage setze `external` und `marketLibrary` auf true. Eine private Freigabe kann statt oder zusätzlich zu `bodies` ein `gateway` mit HTTPS-Ursprung, eigenem Bearer-Token, erlaubten Datenarten und `maximumCents: 0` enthalten. Die Quelle muss Abrufe ohne Einzelkosten und dauerhafte Speicherung erlauben. Jedes Modul benötigt eine Bestätigung.

Für einen lokalen Katalog lege ein privates UTF-8-Array in `DIR/market-library.json` ab (Modus 0600, höchstens 32 MiB). Füge `"marketLibrary":true` der vollständigen Auswahl hinzu. Der Controller prüft alle Freigaben und stellt der App eine private Kopie bereit. Diese Option fügt keinen externen Netzzugang hinzu. Jeder Eintrag enthält `grantId`, `organizationId`, `workspaceId`, `customerId` (UUIDs), `keepCopy:true`, `expiresAt` (UTC-Millisekunden) und `bodies` (mindestens ein Objekt vom Typ domainSnapshot oder marketLinks). Verwende nur Freigaben für die dauerhafte Speicherung bei dieser Website. Nach Ablauf enden neue Übernahmen. Bereits gespeicherte Kopien und deine Eingabedatei bleiben bestehen. Nimm bei jeder Änderung alle weiteren benötigten Optionen erneut auf.
