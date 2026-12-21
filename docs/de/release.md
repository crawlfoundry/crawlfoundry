# Signiertes Update für den stabilen Kanal vorbereiten

[English](../release.md) · [Freigabevoraussetzungen](mitwirken.md) · [Updateverfahren](../adr/0014-update-channel.md)

Diese Anleitung richtet sich an Maintainer einer geprüften Version für Linux amd64. Die Veröffentlichung erfordert eine eigene Entscheidung. Der Workflow erstellt Dateien und prüft sie. Er erhält keinen privaten Schlüssel und installiert oder veröffentlicht nichts.

Erfasse [Last und Dauerbetrieb](release-last.md) am isolierten Build vor der Signatur des Freigabedatensatzes.

## Vor dem Build

1. Im geprüften Commit [release-notes.json](../../deploy/templates/release-notes.json) ausfüllen. Den Platzhalter `YYYY-MM-DD` durch den tatsächlichen Veröffentlichungstag ersetzen. Version, erwartete Ausfallzeit und Texte in beiden Sprachen ergänzen. Das [Schema](../../deploy/check-update.ts) erwartet Klartext. Im stabilen Kanal ist `automation` Pflicht. Das Beispiel zeigt eine fiktive Version.
2. `CF_RELEASE_PUBLIC_KEY` auf den unabhängig bestätigten öffentlichen Ed25519-Schlüssel im SPKI-PEM-Format setzen. `CF_PREDECESSOR_DIST` enthält den Pfad zur vorherigen Distribution, `CF_PREDECESSOR_EVIDENCE` den Pfad zu ihren signierten Nachweisen. Beide Versionen und den Schlüssel getrennt aufbewahren. Testvorgänger sind im stabilen Kanal ausgeschlossen.
3. Den sauberen Commit mit der festgelegten Node-Version und dem Lockfile bauen. Den [signierten Freigabedatensatz und die Image-Signaturen](../../deploy/attestation.ts) separat bereitstellen. `CF_RELEASE_EVIDENCE` auf deren Verzeichnis einschließlich `measurements.jsonl` setzen. Die geprüften Images vorab laden. `corepack pnpm package` und `corepack pnpm test:release` ausführen. Fehlende Nachweise blockieren die Freigabe.

```json
{
  "version": "1.2.3",
  "published": "2026-03-01",
  "automation": "manual",
  "downtimeMinutes": 5,
  "en": {
    "features": [],
    "fixes": ["Report export"],
    "security": [],
    "breaking": [],
    "steps": ["Review the export settings."]
  },
  "de": {
    "features": [],
    "fixes": ["Berichtsexport"],
    "security": [],
    "breaking": [],
    "steps": ["Exporteinstellungen prüfen."]
  }
}
```

Für Migrationen, ein anderes PostgreSQL-Image, eine neue Hauptversion, inkompatible Änderungen oder notwendige Eingriffe `manual` verwenden. Für `patch` und `feature` die Ausfallzeit und alle fünf Listen in beiden Sprachen angeben. `steps` und `breaking` müssen leer sein. Ein Patch behält die Nebenversion bei, behebt mindestens einen Fehler oder ein Sicherheitsproblem und enthält keine neuen Funktionen. Ein Funktionsupdate erhöht die Nebenversion und nennt die Neuerungen. Jede Installation prüft ihre eigene Richtlinie und Kompatibilität.

### Erstinstallation ohne geeigneten Vorgänger

Für das erste signierte Installationspaket beide Variablen `CF_PREDECESSOR_*` weglassen. Der Build verwendet den lokalen Testvorgänger 0.0.0. Die bestehenden Erstinstallations-, Proxy- und Wiederherstellungstests auf Einmalrechnern durchführen und die vollständigen signierten Nachweise für das Paket einholen. Mit diesen Eingaben `corepack pnpm test:release` ausführen. Das Paket nach Prüfung separat verteilen. Der Testvorgänger ist für den stabilen Kanal gesperrt. Ein späterer Kanaltest benötigt einen echten signierten Vorgänger mit kanalgeeigneter CLI.

## Signatur und Prüfung trennen

Eine positive `SEQUENCE` reservieren, die höher ist als jede bisher veröffentlichte Folgenummer. Das gilt auch bei Verlängerungen. `EXPIRY` auf einen künftigen UTC-Unix-Zeitpunkt in Millisekunden setzen. In beiden Durchläufen denselben geprüften Commit, dieselben Freigabedateien, dieselbe Node-Version, Folgenummer und Ablaufzeit verwenden. Neue Zielordner außerhalb beider Distributionen wählen.

```sh
node tools/release-update.ts prepare "$DRAFT" "$SEQUENCE" "$EXPIRY"
```

Vor der Signatur unabhängig kontrollieren, ob `stable.json` dem bestätigten Release und der reservierten Folgenummer entspricht. Dazu gehören Name, Bytezahl und SHA-256 des Archivs. Die lokal reproduzierten Bytes vergleichen. Nur den überprüften Index auf das Signaturgerät übertragen. Mit dem bestehenden Ed25519-Freigabeschlüssel die unveränderten UTF-8-Bytes einschließlich des letzten Zeilenumbruchs (LF) signieren. Auf dem Offline-Gerät geht das zum Beispiel mit [OpenSSL](https://docs.openssl.org/3.5/man1/openssl-pkeyutl/).

```sh
openssl pkeyutl -sign -rawin -inkey "$OFFLINE_KEY" -in stable.json -out stable.sig
```

Nur die 64 Byte lange binäre Signatur zurückgeben. Auf dem Release-Runner das Paket erneut erzeugen und prüfen.

```sh
node tools/release-update.ts verify "$OUTPUT" "$SEQUENCE" "$EXPIRY" "$SIGNATURE"
```

Die Signatur deckt den Index mit der Prüfsumme des Archivs ab. Vor der Veröffentlichung muss zusätzlich eine der folgenden Abnahmen gelingen.

- Nur für `manual` eignet sich `corepack pnpm test:release --manual-channel "$OUTPUT"`. Die Prüfung vergleicht die signierten Versionen und die neu erzeugten Dateien bytegenau. Automatische Angebote werden abgewiesen.
- Für `patch` oder `feature` auf einem eigenen Linux-amd64-Einmalrechner `CF_ISOLATED_INSTALL_TEST=yes corepack pnpm test:release --channel "$OUTPUT"` ausführen. Dieser Weg unterstützt auch manuelle Angebote. Einen lokalen Docker-Socket, Compose, OpenSSL, freie lokale Ports 3410 und 3411, die festgelegten Images beider Versionen, Nginx und das [festgelegte Playwright-Image](../../tests/release/browser.ts) bereitstellen. Ausgehenden Verkehr während des Tests sperren. Alle Freigabeeingaben schreibgeschützt halten.

Das [Labor](../../tests/release/proxies.ts) beginnt mit einer eigenen Installation hinter Caddy. Es beendet den signierten Updateprozess nach der Migration in der Phase `start`. Das Journal muss zur neuen Installation und zum Fingerabdruck der Sicherung aus genau diesem Update passen. Die signierte CLI des Vorgängers stellt dieses Archiv in einem neuen Verzeichnis wieder her. Geprüft werden Quarantäne, neue Epoche, Stilllegung der Quelle, ungültige Sitzungen und Schlüssel, eine archivierte Datei, ein erhaltenes Arbeitspaket, eine Löschung und eine neue Prüfung hinter Nginx. Der Rückweg erfolgt manuell. Das alte Image darf niemals mit der migrierten Datenbank starten.

Zwei weitere Installationen des signierten Vorgängers müssen das Update hinter Caddy und Nginx erfolgreich abschließen. Jeder Lauf prüft eine Sicherung, zeigt das lokal signierte Angebot an und verlangt eine Ablehnung außerhalb des Wartungsfensters. Anschließend nutzt er `apply-channel --automatic` für automatische Angebote oder bestätigt die angezeigte Folgenummer für ein manuelles Update. Er prüft die Sicherung beim Update, Zielversion, bisherige Webdatei, zwei offene Browserkontexte, Ereignisstrom, gespeichertes Audit und Schlüsselwiderruf. Das Workflowprotokoll aller drei Läufe samt abschließendem Vergleich der signierten Dateien, Versionen, Folgenummer, Richtlinie und Archivprüfsumme aufbewahren.

Lokal prüft `node --test tests/fast/update-channel.test.ts` die signierten Steuerprogramme mit kurzlebigen Schlüsseln, simulierter Docker-Umgebung und simulierter Datenbank. Auf dem isolierten Linux-Rechner führt `corepack pnpm test:install:browser` den Rückweg und beide Proxy-Updates mit dem lokalen Testvorgänger durch. Für das signierte Release bleibt die gesonderte Abnahme erforderlich.

Bei einem Fehler anhalten, die Eingaben prüfen und die unvollständige Ausgabe verwerfen. Nach separater Freigabe genau `stable.json`, `stable.sig` und `crawlfoundry-VERSION.json.gz` gemeinsam bereitstellen. Das Archiv enthält reguläre Dateien aus `dist/` und fünf Nachweise unter `evidence/`. Rohmessungen und den vertrauenswürdigen Schlüssel getrennt halten. Für eine vorhandene Version das Archiv niemals ersetzen. Für eine Verlängerung eine höhere Folgenummer und neue Signatur verwenden.

## Optionaler manueller Workflow

Bei `verify` die Option `proxy_lab` nur wählen, wenn der Einmalrechner die Laborvoraussetzungen erfüllt. Ohne diese Option kann der Workflow ausschließlich manuelle Angebote freigeben.

Der [Workflow](../../.github/workflows/release.yml) läuft nur auf dem Standardbranch. Die Umgebung `stable-release` mit Freigabe durch Prüfer und einer Beschränkung auf den Standardbranch schützen. Einen isolierten [Einmal-Runner](https://docs.github.com/en/actions/reference/security/secure-use) mit dem Label `cf-release` ausschließlich für diesen geprüften Workflow zulassen. Er benötigt Linux x64, Docker Compose, Gitleaks 8.30.1 und die geprüften Images. Eingaben außerhalb von Checkout und temporären Ordnern schreibgeschützt bereitstellen. In der GitHub-Umgebung die Variablen `CF_RELEASE_PUBLIC_KEY` und `CF_RELEASE_ROOT` hinterlegen. Letzterer Pfad enthält `evidence/`, `previous/dist/` und `previous/evidence/`. Für den zweiten Durchlauf dort `stable.sig` ergänzen.

`prepare` starten, das unsignierte Artefakt offline prüfen und anschließend `verify` mit demselben Commit, derselben Folgenummer und Ablaufzeit starten. Nur das geprüfte Artefakt kommt für die Veröffentlichung infrage. Die Aufbewahrungszeit beträgt sieben Tage. `node --test tests/fast/release-update.test.ts` prüft den vollständigen lokalen Übergang mit temporären Schlüsseln.
