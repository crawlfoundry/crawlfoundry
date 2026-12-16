# HTTPS-Abrufe für die eigene verifizierte Website isolieren

[English](../https-egress.md) · [Website freigeben oder Freigabe widerrufen](https-freigabe.md)

Standardmäßig hat der Browserdienst keinen Netzzugang. Dieses optionale Profil ist für eine einzelne eigene Website auf einer dafür eingerichteten Linux-Installation gedacht. Die CLI richtet kein Netz ein und ändert die Firewall des Hosts nicht. Lasse das Profil deaktiviert, bis du die Netzgrenze unabhängig geprüft hast. Das [isolierte HTTPS-Labor](https-labor.md) bleibt getrennt.

## Netzgrenze vorbereiten

1. Behalte das Browser-Image, den unprivilegierten Benutzer, das schreibgeschützte Dateisystem, die Ressourcenlimits, seccomp, den Entzug aller Linux-Capabilities und `no-new-privileges` aus [Compose](../../deploy/templates/compose.yaml) bei. Betreibe genau einen Browserprozess. Das einzige gemeinsam eingebundene Volume enthält den privaten Worker-Socket unter `/srv/crawl/bridge`. Der Browser erhält keinen Zugriff auf das Produktnetz, Hostdienste, den Docker-Socket, Zugangsdaten oder Schlüssel.
2. Verwende einen eigenen Linux-Netzwerk-Namespace mit Punkt-zu-Punkt-Verbindung. Der Dienst braucht genau eine IPv4-Adresse außerhalb von Loopback und ausschließlich direkte `/32`-Routen zum Resolver und zu den freigegebenen IPv4-Adressen der Website. Es darf keine Standardroute, LAN-Route, alternative Routingtabelle oder externe IPv6-Route geben. Der Dienst prüft beim Start und vor jeder Verbindung die Schnittstellen, die Linux-Routendateien und die Prozessrechte.
3. Sperre außerhalb des Browserdienstes grundsätzlich alle Verbindungen. Erlaube DNS nur zum festgelegten Resolver auf UDP/TCP 53 und TLS nur zu den geprüften IPv4-Zielen auf TCP 443. Setze diese Grenzen auch nach einer Adressübersetzung durch. Sperre Host-, Verwaltungs-, private, reservierte, Metadaten- und eigene Adressen. Die Prüfung im Namespace kann die Filter des Hosts und das nachgelagerte Routing nicht bestätigen.
4. Prüfe das tatsächliche Netz vor der Nutzung und nach jeder Änderung mit kontrollierten Gegenstellen und synthetischem DNS. Bei geänderten oder gemischten DNS-Antworten, fremden Weiterleitungen, Metadatenadressen, in IPv6 eingebetteten IPv4-Adressen und eingebundenen Ressourcen darf keine Verbindung zu geschützten Zielen entstehen. Prüfe auch, dass keine geschützten Inhalte in Belegen oder beim Lesezugriff erscheinen. Fehlt ein Nachweis, bleibt das Netz getrennt.

## Browserdienst konfigurieren

Setze beide Variablen ausschließlich im isolierten Browserdienst. Lasse `CF_HTTPS_PROFILE`, `CF_PREVIEW_ORIGIN`, `CF_PREVIEW_SLOT`, Proxy-Variablen, Node-Debugoptionen und eigene Zertifikatseinstellungen weg. Starte den Browserdienst neu und warte, bis der Worker das genaue Profil erkannt hat.

- `CF_PUBLIC_HTTPS_PROFILE` erhält die unveränderte private JSON-Ausgabe von `approve-public-https`. Sie bindet Organisation, Workspace, HTTPS-Ursprung, Freigabe-ID und Ablaufzeit. Einzelprüfungen und stündliche Serien sind auf 24 Stunden begrenzt. Bei einer ausdrücklich [geplanten Serie](https-freigabe.md#eine-begrenzte-serie-planen) ist auch der Rhythmus festgelegt. Tägliche Serien laufen spätestens nach sieben Tagen ab, wöchentliche nach 28 Tagen.
- `CF_PUBLIC_HTTPS_NETWORK` erhält ein separates [JSON-Objekt](../../apps/worker/src/gateway/targets.ts). Ersetze sämtliche Platzhalter. Das Beispiel kann keinen Netzzugang aktivieren.

```json
{
  "approvalId": "<dieselbe UUID wie im Profil>",
  "contact": "<öffentliches Postfach am exakt freigegebenen Hostnamen>",
  "nameserver": "<fester öffentlicher IPv4-Resolver>",
  "destinations": ["<geprüfte öffentliche Website-IPv4>", "<geprüfte Website-IPv6 falls vorhanden>"],
  "own": ["<Browser-IPv4>", "<öffentliche Adressen der Installation und des Netzausgangs>"]
}
```

Trage jede Adresse genau einmal ein. Nimm alle geprüften A- und AAAA-Adressen auf, höchstens 16 und darunter mindestens eine IPv4-Adresse. Der Browser prüft vor jeder Verbindung beide Antwortmengen und verbindet sich mit einer geprüften IPv4-Adresse. In `own` gehören alle eigenen Adressen der Installation, höchstens 64 und darunter mindestens eine öffentliche Adresse. Resolver und eigene Adressen dürfen keine Website-Ziele sein. Eine neue Adresse außerhalb der Liste erfordert eine erneute Prüfung.

## Audit begrenzen und Abrufe beenden

Der Worker prüft die Berechtigung vor jeder DNS-Abfrage und erneut vor jedem GET. TLS verwendet den freigegebenen Hostnamen und die mitgelieferten Stammzertifikate. Die öffentliche Kontaktadresse steht in der Browserkennung `CrawlFoundry`. Nutze ein betreutes Funktionspostfach und keine private Anmeldeadresse. Der Dienst sendet jeweils nur eine Anfrage mit mindestens einer Sekunde Abstand zur nächsten. Vor dem HTML-Abruf prüft er `robots.txt`. Bei längerer Wartezeit, einer nicht unterstützten Abrufrate, HTTP 429 oder 503 stoppt er. Mit `User-agent: CrawlFoundry` und `Disallow: /` in der Robots-Datei sperrst du die Website für den Crawler. Regeln gelten im selben Lauf höchstens 60 Sekunden aus dem Zwischenspeicher.

Ein Audit hat 90 Sekunden plus 1,5 Sekunden je Seite. 5.000 Seiten erhalten bei einer Anfrage pro Sekunde also rund zwei Stunden. Pro Abruf gelten 15 Sekunden, pro Schritt 4,5 Sekunden und je Ressource höchstens fünf Weiterleitungen innerhalb desselben HTTPS-Ursprungs. Der Dienst akzeptiert unkomprimierten UTF-8-Text oder HTML bis 512 KiB. Er sendet keine Anmeldedaten und folgt keinen Links mit Abfrageparametern. Scheitert der TCP-Verbindungsaufbau, kann er einmal pro Lauf eine weitere freigegebene IPv4-Adresse unter denselben Bedingungen verwenden. Ein Standardlauf lädt keine Skripte, Frames oder weiteren Ressourcen. Für das [optionale Rendering](renderer.md) darf nur der Abrufdienst bis zu vier Skriptpfade pro Seite vom selben Ursprung abrufen. Weiterleitungen für Skripte sind gesperrt. Der separate Chromium-Dienst bleibt offline.

Für einen sofortigen Stopp beende den Browserdienst, [widerrufe die Freigabe](https-freigabe.md), entferne beide Variablen und stelle den Standardbetrieb ohne Netzzugang wieder her. Eine neue Freigabe benötigt eine passende neue Netzkonfiguration. Verwende keine frühere Freigabe-ID.

## Abrufdienst für Website-Crawls

Crawls mit einem Klick ([ADR 0008](../adr/0008-site-crawl.md)) nutzen einen Abrufdienst für die Websites aller Workspaces. Schalte ihn mit der [Vorlage für Website-Crawls](../../deploy/templates/site-crawl.yaml) ein. Ergänze `"siteCrawl": { "contact": "crawler@deine-domain.example" }` in `instance.json`, lege `site-crawl.yaml` aus den Vorlagen neben `compose.yaml` und starte die Dienste neu. Der Kontakt steht im User-Agent. Ohne ihn startet der Dienst nicht.

- Der Dienst setzt `CF_SITE_CRAWL=1` und `CF_CRAWL_CONTACT`. `CF_CRAWL_DNS` legt optional einen öffentlichen Resolver fest.
- Er behält den unprivilegierten Prozess, entfernte Capabilities, `no-new-privileges` und seccomp und prüft sie beim Start und vor jeder Verbindung.
- Jede DNS-Antwort muss öffentlich sein und außerhalb der Installation liegen, sonst wird der ganze Name abgelehnt. Verbindungen gehen nur an das geprüfte IPv4-Literal. Weiterleitungen bleiben auf derselben Origin. robots.txt, Crawl-delay und Host-Pool gelten.
- Sperre private, link-lokale, Metadaten- und Installationsbereiche für den Browser-Container zusätzlich in der Host-Firewall.
- Auf dem Entwicklerrechner startet `tools/developer.ts` dasselbe Gateway im Prozess, ohne die Betriebssystemprüfungen. Setze `CF_CRAWL_CONTACT` oder `crawl.json` mit `{ "contact": "…" }` neben den Entwicklerdaten, um einen Kontakt zu senden.
