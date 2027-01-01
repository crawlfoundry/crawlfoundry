# Öffentliche Websites, Grenzen und eigene Freigabe

Jedes Mitglied mit Schreibrecht startet über **Site Audit → Neuer Crawl** einen Crawl der Workspace-Website, bis zu 5.000 Seiten. Dafür ist keine Freigabe nötig. Diese Seite richtet sich an Betreiber. Sie erklärt, wie sich der Abrufdienst verhält und wie du größere oder wiederkehrende Prüfungen einer eigenen Website freigibst.

## Netz des Abrufdienstes

Bei einer neuen Online-Installation auf deinem Server sind Crawls ohne Kontaktadresse eingeschaltet. Updates behalten deine Wahl bei. Nach einer Offline-Installation oder Wiederherstellung sind Crawls aus. Mit `crawler --disable` und `crawler --enable` [änderst du das für die ganze Installation](installation.md#öffentliche-websites-crawlen).

Die Kennung beginnt mit einem Android- oder Desktop-Browser und enthält `CrawlFoundry/0.1`. Ohne Kontaktadresse steht darin `user-requested site audit`. Für beide Geräte gelten die Regeln für `CrawlFoundry` in der robots.txt.

Mit `crawler --contact ADRESSE` schaltest du Crawls ein und zeigst besuchten Websites ein öffentliches Postfach. Mit `crawler --enable` entfernst du die Adresse wieder. Deine Anmeldeadresse wird nie automatisch übernommen.

Der Dienst nutzt ein eigenes Netz ohne IPv6. Bei HTTPS prüft er immer das Zertifikat und den Namen der Website und verlangt mindestens TLS 1.2.

- Ziele: Jede DNS-Antwort muss öffentlich sein. Eine einzige private oder reservierte Adresse sperrt den ganzen Namen. Der Dienst verbindet sich nur mit einer geprüften IPv4-Adresse. Er prüft jede Weiterleitung erneut und folgt höchstens fünf auf derselben Website.
- Tempo: bis zu drei Verbindungen je Website und drei bis fünf Anfragen pro Sekunde. Ein langsamer Server, eine Wartezeit in der robots.txt oder die Antworten 429 und 503 bremsen oder pausieren den Crawl.
- Ausschluss: `User-agent: CrawlFoundry` mit `Disallow: /` in der robots.txt nimmt eine Website aus.
- Größe: HTML bis 8 MiB je Seite, 30 Sekunden je Anfrage. Sitemaps bis 50 MiB je Datei, auch mit gzip komprimiert, und bis zu 500 Dateien aus einem Index. Das Lesen der Sitemaps dauert höchstens fünf Minuten.
- Zeit: fünf Minuten plus drei Sekunden je Seite. 5.000 Seiten haben 4 Stunden und 15 Minuten.
- Prozess: Der Dienst läuft ohne Root-Rechte, behält keine Linux-Capabilities und prüft seine Einschränkungen beim Start und vor jeder Verbindung. Er hat keine Zugangsdaten und keinen Zugriff auf die Datenbank.

Deine Website und deine Installation können dieselbe öffentliche IP-Adresse nutzen. Der Crawler sperrt diese Adresse ab Werk nicht. Sperre für `crawl-egress` in der Firewall deines Servers private und link-lokale Adressen sowie Metadatendienste. Schütze auch die Installation vor Zugriffen des Crawlers. Bei geteilter IP-Adresse kannst du im vorgeschalteten Webserver den Zugriff auf den Namen der Installation sperren. Der Installer ändert deine Firewall nicht.

## Eine eigene Website freigeben

Schalte öffentliche Website-Crawls mit `crawler --disable` aus, bevor du `approve-public-https` oder `approve-https-lab` nutzt. Der Abrufdienst kann jeweils nur ein Profil nutzen.

Eine Freigabe ist freiwillig. Nötig ist sie für [Crawls mit mehr als 5.000 Seiten](#5001-bis-10000-seiten-im-eigenbetrieb-prüfen) und für [eine begrenzte Serie](#eine-begrenzte-serie-planen). Die öffentliche Prüfung mit Freigabe nutzt einen eigenen, isolierten Browserdienst auf einem dafür eingerichteten Linux-Rechner. Lass ihn vom Netz getrennt, bis du [das Netz geprüft](#das-netz-für-eine-freigegebene-website-isolieren) hast.

1. Melde dich mit dem Betreiberkonto an. Du musst zugleich Inhaber der Organisation mit vollem Zugriff sein. Der Auftragspreis muss null sein.
2. Lege für deine Website einen Workspace an und öffne **Site Audit → HTTPS einrichten**. Prüfe Organisation, Workspace und den genauen Hostnamen. Er muss sich vom Hostnamen der Installation unterscheiden.
3. Wähle den Nachweis. Eine Prüfdatei funktioniert ohne ein weiteres Konto. Für Google verbindest du die Search Console mit deinem eigenen Konto und wählst die Property des genauen Hostnamens, `sc-domain:<hostname>` oder `https://<hostname>/`. Der Dienst prüft dort jedes Mal die Inhaberrechte. Eine übergeordnete Domain, ein Unterverzeichnis oder das freigegebene Konto eines anderen Mitglieds reichen nicht aus.

Übernimm die IDs aus dem Einrichtungsdialog. Gib als `HTTPS_ORIGIN` die HTTPS-Adresse in Kleinbuchstaben an, ohne abschließenden Schrägstrich, Pfad, Port oder Parameter. Verwende bei internationalisierten Domains die ASCII-Schreibweise.

### Prüfdatei

Gib als `PRIVATE_DIR` einen vorhandenen privaten Ordner an. Der Befehl erzeugt darin eine einzelne Datei und überschreibt nie eine frühere.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --verification-directory "$PRIVATE_DIR" --confirm
```

Veröffentliche `crawl-foundry-verification.txt` im Stammverzeichnis der Website mit Status 200 und `Content-Type: text/plain`, ohne Weiterleitung, Komprimierung, Anmeldung oder Zwischenspeicher. Lass die 64 Zeichen unverändert und erlaube die Datei in der robots.txt. Bei Verlust brauchst du eine neue Freigabe.

### Search Console

Lass `--verification-directory` weg, um das verbundene Google-Konto zu nutzen.

### Browserdienst einschalten

Beide Varianten geben das Browserprofil aus. Bewahre das JSON vertraulich auf und merke dir die `approvalId`. Hinterlege es beim isolierten Browserdienst als `CF_PUBLIC_HTTPS_PROFILE` und richte `CF_PUBLIC_HTTPS_NETWORK` wie unten beschrieben ein. Sobald der Worker den passenden Dienst bestätigt, erscheint für das Betreiberkonto **Website über HTTPS prüfen**.

Eine Freigabe gilt 1 bis 1440 Minuten. Je Host kann über alle Organisationen hinweg nur eine aktiv sein. Eine Erneuerung erzeugt eine neue ID, danach aktualisierst du beide Einstellungen.

## Jede Prüfung bestätigen

Prüfe Adresse, Nachweis, Ablauf und Seitenlimit. Bestätige Inhaberschaft und Abruf und wähle **Prüfung starten**. Der Server prüft die Inhaberschaft bei jedem Lauf erneut. Eine fehlende oder geänderte Datei oder verlorene Inhaberrechte bei Google beenden die Freigabe. Ein Netzwerkfehler sperrt nur diesen Start. Warte mindestens zehn Sekunden, bevor du es erneut versuchst.

Je Host sind ein laufender Auftrag und bis zu 100 öffentliche Starts je UTC-Tag möglich, abgebrochene Versuche zählen mit. Nach einem Neustart des Workers geht es mit den gesicherten Seiten weiter. Das [JavaScript-Rendering](renderer.md) umfasst bis zu 50 Seiten einer freigegebenen Prüfung.

- **Klicktiefe und Pfade** grenzt eine Prüfung ein. **Nur Seiten unter diesen Pfaden** nimmt bis zu 50 Einträge, **Diese Pfade auslassen** bis zu 100, je einen pro Zeile ohne Domain, Parameter oder Platzhalter. Ausschlüsse haben Vorrang. `/blog` umfasst alles darunter, `/blogger` gehört nicht dazu.
- Die Sitemap ist zunächst ausgeschaltet. Sie liefert Adressen innerhalb des Seitenlimits und erhöht es nie.
- **Ressourcenstatus prüfen** fragt den HTTP-Status von bis zu 500 Bildern, Stylesheets und Skripten innerhalb von zehn Minuten ab. Bei neuen HTML-Prüfungen und neuen Serien ist die Dateiprüfung eingeschaltet. Bei einer Einzelprüfung mit JavaScript oder einer Nachprüfung entfällt sie. Bestehende Serien bleiben unverändert. Bei 401, 403, 429 und 503 bleibt die Datei ungeprüft. Bei anderen Fehlerantworten siehst du einen Befund. Meldet die Website für die Übertragung mehr als 1 MB, siehst du eine Warnung. Ohne verwertbare Antwort zeigt der Bericht **Status nicht messbar**.

### 5.001 bis 10.000 Seiten im Eigenbetrieb prüfen

Nur der Betreiber, dem auch die Organisation gehört, kann diesen Einzellauf für eine eigene Website freigeben. Der Auftragspreis muss null und die Abrechnung von Rechenleistung ausgeschaltet sein. Aktualisiere zuerst Server, Worker und Clients gemeinsam.

1. Erzeuge eine neue [Prüfdatei](#prüfdatei) und ergänze den Befehl um `--max-pages 10000`. Wähle eine Freigabe, die für den Lauf reicht, etwa `--minutes 720`. Lass `--repeat` weg. Tausche die Datei auf der Website aus und aktualisiere beide Einstellungen des Browserdienstes.
2. Sende in der Betreibersitzung einen bestätigten Auftrag an `POST /api/v1/workspaces/{workspaceId}/sources/public-https/start`. Verwende die aktuellen Werte für `origin`, `approvalId` und `version`, dazu `confirmed: true`, eine ganze Zahl von 5001 bis 10000 für `pageLimit` und entweder `rendering: "off"` oder `rendering: "all"`. Lass `render`, `packageId`, `urls` und `assets` weg.
3. Bei 10.000 Seiten hat der Crawl 8 Stunden und 25 Minuten Zeit. Das Rendering hat ein eigenes Limit von 50 Minuten. Die tatsächlich geprüfte Seitenzahl steht in `pagesChecked`. Bei vollständigem Rendering hat `render.state` den Wert `complete`, `render.rendered` entspricht `pagesChecked` und es gibt weder Fehler noch übersprungene Seiten.

### Eine begrenzte Serie planen

Normale Crawls wiederholst du mit **Automatisieren** im Site Audit. Eine Serie mit Inhabernachweis braucht eine eigene Freigabe. Ergänze den Befehl um eine dieser Optionen.

| Option            | Minuten         | Prüfungen |
| ----------------- | --------------- | --------- |
| `--repeat hourly` | 70 bis 1440     | 2 bis 7   |
| `--repeat daily`  | 1450 bis 10080  | 2 bis 7   |
| `--repeat weekly` | 10090 bis 40320 | 2 bis 4   |

Übernimm das neue Profil in den Browserdienst und öffne **Site Audit → Prüfungen planen**. Wähle den ersten Termin in UTC, die Anzahl und das **Seitenlimit je Termin** mit höchstens 25 Seiten. Der letzte Termin muss mindestens fünf Minuten vor Ablauf liegen. Nach dem Speichern lassen sich die Einstellungen nicht mehr ändern. Eine Serie liest HTML ohne JavaScript.

Jeder Termin prüft Zugriff, Freigabe und Inhaberschaft erneut. Ein versäumter Termin verfällt nach fünf Minuten und wird nicht nachgeholt. Der **HTTPS-Prüfplan** zeigt alle Termine. **Prüfplan stoppen** und dann **Widerrufen** beendet die Freigabe.

## Das Netz für eine freigegebene Website isolieren

Für dieses Profil richtet der Controller kein ausgehendes Netz ein. Bereite die Grenze selbst vor und lass das Profil ausgeschaltet, wenn ein Punkt fehlt.

1. Behalte Image, unprivilegierten Benutzer, schreibgeschütztes Dateisystem, Ressourcenlimits, seccomp, entzogene Capabilities und `no-new-privileges` aus dem Paket bei. Betreibe genau einen Browserprozess. Gemeinsam eingebunden ist nur der Worker-Socket unter `/srv/crawl/bridge`.
2. Verwende einen eigenen Netzwerk-Namespace mit einer IPv4-Adresse neben Loopback und direkten `/32`-Routen nur zum Resolver und zu den freigegebenen Adressen. Standardroute, LAN-Route und externe IPv6-Route sind nicht erlaubt.
3. Sperre alles andere außerhalb des Browserdienstes. Erlaube DNS zum gewählten Resolver auf Port 53 und TLS zu den geprüften Adressen auf Port 443. Setze das auch nach einer Adressübersetzung durch.
4. Prüfe vor der Nutzung und nach jeder Änderung mit kontrollierten Gegenstellen: Geänderte oder gemischte DNS-Antworten, fremde Weiterleitungen, Metadatenadressen, in IPv6 eingebettete IPv4-Adressen und eingebundene Ressourcen dürfen kein geschütztes Ziel erreichen.

Setze `CF_PUBLIC_HTTPS_NETWORK` beim Browserdienst auf dieses JSON-Objekt. Ersetze jeden Platzhalter.

```json
{
  "approvalId": "<dieselbe UUID wie im Profil>",
  "contact": "<öffentliches Postfach am freigegebenen Hostnamen>",
  "nameserver": "<fester öffentlicher IPv4-Resolver>",
  "destinations": ["<geprüfte öffentliche Website-IPv4>", "<geprüfte Website-IPv6 falls vorhanden>"],
  "own": ["<Browser-IPv4>", "<öffentliche Adressen der Installation und des Netzausgangs>"]
}
```

Trage alle geprüften Adressen der Website ein, höchstens 16 und darunter mindestens eine IPv4-Adresse. In `own` stehen alle Adressen der Installation, höchstens 64 und darunter mindestens eine öffentliche. Bekommt die Website eine neue Adresse, prüfst du erneut.

## Zugriff beenden

Öffne den Dialog der öffentlichen Prüfung und wähle **Freigabe widerrufen**, dann **Widerrufen**. Das Betreiberkonto kann die ID auch auf dem Server zurückziehen.

```sh
node dist/cf.mjs revoke-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Stoppe den isolierten Browserdienst und entferne beide Variablen und die veröffentlichte Datei. Eine schon gesendete Anfrage kann noch beantwortet werden. Veröffentlichte Berichte behalten ihre Quelle. Nach Ablauf, Widerruf, Wiederherstellung oder einer geänderten Mitgliedschaft brauchst du eine neue Freigabe.

## Statische Dateien ohne Internet prüfen

Der Upload in der App prüft Dateien direkt. Schalte öffentliche Website-Crawls mit `crawler --disable` aus, bevor du `site` nutzt. Für einen Test über HTTP kann der Betreiber einen öffentlichen HTML-Export in einem isolierten Vorschaunetz bereitstellen. Verwende einen Hostnamen unter `.test` oder `.example`.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --origin http://preview.test \
  --directory "$HOME/public-html" --email "$OWNER_EMAIL" --organization "$ORG_ID"
```

Der Betreiber muss aktiver Inhaber der Organisation mit vollem Zugriff sein. Der Auftragspreis muss null sein.

Nach `site` kannst du öffentliche Crawls erst wieder einschalten, wenn du die Vorschau entfernt hast. Deine HTML-Dateien und dein Workspace bleiben erhalten.

```sh
node dist/cf.mjs site --home "$HOME/crawl/instance" --disable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --enable
```
