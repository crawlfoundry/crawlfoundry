# Keyword-Kennzahlen im Cloud-Labor prüfen

[English](../cloud-metrics.md)

Das Labor prüft eine eigenständige Cloud-Installation für nationale Keyword-Kennzahlen. Es verwendet ausschließlich erfundene Konten. Es aktiviert keinen Einkauf, nimmt keine Zahlung an und ändert keine bestehende Installation.

## Lokalen Start prüfen

Im Quellverzeichnis mit den Projektabhängigkeiten und dem lokalen PostgreSQL für die Tests ausführen.

```sh
node tools/cloud-metrics-lab.ts rehearse --compose
```

Der Befehl erzeugt eine eigene Installationsepoche und ein kurzlebiges Profil. Er startet PostgreSQL lokal, migriert eine leere Datenbank in der Betriebsart `cloud` und startet die App mit der Anmelderolle und dem Marktworker im Prüfprozess. Die App muss auf `/health` mit HTTP 204 antworten. Der Worker registriert die Keyword-Warteschlange. Sein Testtransport verweigert jeden externen Aufruf. Der Prüflauf vergleicht den Kontobezug der Preiskarte mit PostgreSQL und kontrolliert, dass keine Freigaben, Gutschriften oder Aufträge vorliegen. Anschließend beendet er die Dienste und entfernt die temporären Dateien.

Mit `--compose` prüft Docker Compose zusätzlich offline die zusammengeführte Konfiguration von `deploy/templates/compose.yaml` und `deploy/templates/cloud-metrics-lab.yaml`. Die Prüfung benötigt das Compose-Plugin, startet keine Container und lädt keine Images. Alle Netze sind intern. Es gibt keinen veröffentlichten Port. Ohne das Plugin den Zusatz weglassen. In der Ausgabe steht dann `compose` auf `skipped`. Ein erfolgreicher Durchlauf meldet für App und Marktworker `ready` sowie null Aufrufe und null Einkäufe.

## Zwei private Dateien prüfen

Für eine gesonderte Prüfung ausschließlich synthetische Labordaten verwenden. Ein eigenes geschütztes Verzeichnis außerhalb des Quellbaums anlegen. Unter Unix benötigt es Modus 0700 und die beiden regulären Dateien Modus 0600. Unter Windows den Zugriff auf das Betreiberkonto beschränken. Keine Verknüpfungen, weiteren Dateien oder alternativen Anbieterprofile verwenden.

| Datei            | Inhalt und Empfänger                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloud-card`     | Nur das JSON-Objekt der Preiskarte. Die App erhält es unter `/run/secrets/cloud-card`.                                                                             |
| `cloud-supplier` | Ein JSON-Objekt mit der identischen Karte in `card` sowie `account` mit `login` und `password`. Nur der Marktworker erhält es unter `/run/secrets/cloud-supplier`. |

Die Karte enthält die exakte HTTPS-Adresse `origin` ohne Pfad und Port, die Installations-UUID `epoch`, die Tarifversion `priceVersion` ab 2, das künftige Ablaufdatum `validUntil` in UTC-Millisekunden, den positiven Dezimalkurs `eurPerUsd` als Zeichenfolge und die Grenze `riskLimitCents` in ganzen Cent. Für `approvedLoginHash` und `connectLoginHash` jeweils den SHA-256-Wert des kleingeschriebenen Logins in UTF-8 als kleine Hexadezimalzeichen angeben. Die Logins von Cloud und Connect müssen verschieden sein. Kein Endpunkt und kein Lieferantenpreis gehören in die Dateien.

`CF_ORIGIN` und `CF_EPOCH` unabhängig von den Dateien aus der vorgesehenen Laborinstallation übernehmen. Nur die App und der Marktworker verwenden zusätzlich `CF_MARKET_MODE=cloud`. Alle Anwendungsdienste benötigen `CF_SERVICE_MODE=cloud`.

```sh
CF_SERVICE_MODE=cloud CF_MARKET_MODE=cloud CF_ORIGIN="$ORIGIN" CF_EPOCH="$EPOCH" \
  node tools/cloud-metrics-lab.ts check "$PRIVATE_DIR"
```

Diese Vorprüfung liest nur die beiden Dateien und die lokale Konfiguration. Sie gibt `accountId`, `priceVersion`, `validUntil` und `accountHash` aus. Bei einer Abweichung die Installation, die Dateirechte und beide Karten prüfen. Keine echten Zugangsdaten eintragen.

## Was bis zur Freigabe gesperrt bleibt

Der Laborstart erteilt keine Lizenz. Ein eigener Betriebsweg benötigt zwei getrennte [Lieferantenfreigaben](lieferantenfreigabe.md) für dieselbe Organisation, Website, Epoche und das Produkt `keywordMetrics`. Der Kanal `wallet` hat die Organisation als Empfänger, der Kanal `app` die Website. Beide verwenden den Kontobezug `accountHash` der Vorprüfung aus `rateScope(rates)`. Den Login-Hash und den Fingerabdruck des Zahlers getrennt aufbewahren.

Die [Freigabe und Buchung des Zahlungseingangs](kontoauszug.md) erfordern zusätzlich `approve-cloud-funding` und `credit-cloud-payment` mit passender Tarif-ID `accountId` und Version. Diese Schritte gehören nicht ins Labor. Die technische Prüfung belegt weder Vertragsrechte noch Guthaben, einen echten Anbieterabruf oder die Erlaubnis zur Weitergabe über andere Kanäle.
