# Read-only market source · Schreibgeschützte Marktdatenquelle

## English

This Node 24 reference serves snapshots you have already licensed. It makes no outbound calls or purchases. Check the right to retain copies for the [destination website](market-library.md). A bearer token can read **every file in its directory**. Use a separate process, private directory and random token for each grant. Stop the service and revoke the token when rights expire.

1. Put the files outside the checkout and web root. Allow only the service account to read the directory (Unix mode 0700 or 0500, private Windows ACL). Only a trusted publisher should replace files. Use regular files without links.
2. Set `CF_MARKET_SOURCE_DIR` to the absolute directory path. Inject `CF_MARKET_SOURCE_TOKEN` through your secret manager (32–4096 visible ASCII characters without spaces). Set `CF_MARKET_SOURCE_PORT` if needed. Run `node tools/market-source.ts` at the repository root after installing dependencies.
3. The service listens on `127.0.0.1:8787` by default. Forward only the POST route below through your HTTPS reverse proxy. Restrict callers, limit request rates, disable caching and keep headers and bodies out of logs. Configure the grant with the HTTPS origin and matching bearer token.

Name each UTF-8 array after its lowercase ASCII domain, for example `shop.example.json` below. Use [DomainSnapshot](../packages/contracts/src/market-snapshots.ts) or [MarketLinks](../packages/contracts/src/documents.ts) without `delivery`. Each file holds at most 500 entries and 8 MiB. Replace it atomically. Each request reads the current file. The application can reuse recent responses.

The latest observation within the inclusive date range wins, including partial data. Kind, domain, country, language, device, search engine and location must match. Future UTC dates are excluded. Missing data returns `body: null`. Invalid files, ambiguous latest dates and responses over 2 MiB return HTTP 503.

## Deutsch

Dieser Beispieldienst für Node 24 liefert bereits lizenzierte Datenstände. Er tätigt keine externen Abrufe oder Käufe. Prüfe, ob die [Zielwebsite](de/marktkatalog.md) Kopien dauerhaft speichern darf. Ein Token erlaubt den Zugriff auf **alle Dateien im Verzeichnis**. Verwende für jede Freigabe einen eigenen Prozess, ein privates Verzeichnis und ein zufälliges Token. Beende bei Lizenzablauf den Dienst und widerrufe das Token.

1. Lege die Dateien außerhalb des Projekts und des öffentlichen Webverzeichnisses ab. Beschränke den Lesezugriff auf das Dienstkonto (Unix-Modus 0700 oder 0500, private Windows-Zugriffsrechte). Nur eine vertrauenswürdige Stelle darf Dateien ersetzen. Verwende reguläre Dateien ohne Verknüpfungen.
2. Setze `CF_MARKET_SOURCE_DIR` auf den absoluten Verzeichnispfad. Hinterlege `CF_MARKET_SOURCE_TOKEN` in der Geheimnisverwaltung (32–4096 sichtbare ASCII-Zeichen ohne Leerzeichen). Über `CF_MARKET_SOURCE_PORT` kannst du den Port ändern. Starte nach der Installation der Abhängigkeiten im Projektverzeichnis `node tools/market-source.ts`.
3. Der Dienst lauscht standardmäßig auf `127.0.0.1:8787`. Leite über deinen HTTPS-Reverse-Proxy nur die unten genannte POST-Route weiter. Beschränke den Zugriff und die Anfragerate. Deaktiviere den Cache und protokolliere weder Header noch Inhalte. Hinterlege in der Freigabe die HTTPS-Adresse und das zugehörige Token.

Benenne jede UTF-8-Datei nach der Domain in ASCII-Kleinbuchstaben, etwa `shop.example.json` wie unten. Speichere darin ein Array aus [DomainSnapshot](../packages/contracts/src/market-snapshots.ts) oder [MarketLinks](../packages/contracts/src/documents.ts) ohne `delivery`. Pro Datei sind 500 Einträge und 8 MiB möglich. Ersetze die Datei atomar. Der Dienst liest sie bei jeder Anfrage neu. Die Anwendung kann kürzlich erhaltene Antworten wiederverwenden.

Der neueste Stand im Zeitraum einschließlich beider Grenztage zählt, auch bei Teildaten. Datentyp, Domain, Land, Sprache, Gerät, Suchmaschine und Standort müssen übereinstimmen. Künftige UTC-Tage bleiben außen vor. Fehlen passende Daten, erhältst du `body: null`. Bei ungültigen Dateien, mehreren passenden Ständen am neuesten Tag oder Antworten über 2 MiB meldet der Dienst HTTP 503.

## shop.example.json

```json
[
  {
    "kind": "domainSnapshot",
    "domain": "shop.example",
    "market": {
      "engine": "google",
      "market": "DE",
      "language": "de",
      "device": "desktop",
      "location": null
    },
    "source": "Catalogue",
    "date": "2025-01-31",
    "origin": "snapshot",
    "depth": 10,
    "partial": true,
    "total": 7,
    "rows": [{ "phrase": "Rose", "organic": [{ "position": 3, "url": "https://shop.example/rose" }] }]
  }
]
```

## POST /v1/market/latest

```http
Content-Type: application/json
Authorization: Bearer <CF_MARKET_SOURCE_TOKEN>
Idempotency-Key: <[0-9a-f]{64}>

{
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": { "engine": "google", "market": "DE", "language": "de", "device": "desktop", "location": null },
  "from": "2025-01-01",
  "to": "2025-01-31",
  "maximumCents": 0
}
```

`200 OK` · `{"maximumCents":0,"body":<DomainSnapshot | MarketLinks | null>}`
