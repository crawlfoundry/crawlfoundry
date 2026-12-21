# Connect im Eigenbetrieb einrichten

[English](../connect-deployment.md) · [Profil, Freigabe und Belege](connect.md)

Connect ist standardmäßig aus. Der folgende Ablauf gilt für den manuellen Abruf nationaler Keyword-Kennzahlen über zwei getrennte Installationen. Die technische Einrichtung erlaubt noch keinen Einkauf. Vor dem Einsatz müssen die Verantwortlichen die schriftliche Vereinbarung, Lieferantenkonten, Berechtigungen, Zahlungsbelege, Rückerstattungen und das Verfahren für ungeklärte Vorgänge prüfen. Für beide Seiten sind unabhängige Freigaben nötig.

## Konfiguration

**Die erste Auswahl ist dauerhaft.** Die Bestätigung mit `--confirm` bindet die Datenbank an die lokale Seite (`connect-local`) oder das Relay (`connect-cloud`). Einen laufenden Agenten vorher stoppen. Ein Seitenwechsel und die Rückkehr zum Direktkonto sind danach gesperrt. Der Installer setzt `CF_SERVICE_MODE` für alle beteiligten Dienste. Stimmen Betriebsart oder Installationsepoche beim Start nicht mit der Datenbank überein, verweigert der Dienst den Zugriff.

1. Beide Installationen mit eigener HTTPS-Adresse, eigener Installationsepoche und eigener Datenbank einrichten. Den zur jeweiligen Version passenden Installer verwenden. Im Arbeitsverzeichnis der Installation steht `DIR` für das Verzeichnis mit `instance.json`. Die Datenbank muss laufen. Offene Markt- und Keyword-Aufträge zuerst abschließen oder abgleichen.
2. Gespeicherte Direktzugänge für Marktdaten in beiden Installationen entfernen. Connect belegt die Auswahl des Marktdienstes. Die Optionen `external`, `google` und `marketSupplier` entfallen. Unabhängige Autovervollständigung und eine lokale Marktbibliothek können in der Auswahl bleiben. Der Befehl ersetzt die gesamte Auswahl.
3. Pro Installation genau ein eigenes [Profil](connect.md#installation) als UTF-8-JSON in `DIR/connect.json` mit Modus 0600 ablegen. Die Verzeichnisse der Installation und ihrer Geheimnisse benötigen Modus 0700. Auf der lokalen Seite ausschließlich das lokale Profil mit dem geprüften öffentlichen Schlüssel des Relays verwenden. Nur das Relay erhält das dafür freigegebene Lieferantenkonto.
4. Pro Seite eine separate private Auswahldatei erstellen. Die folgende Auswahl enthält Platzhalter für die lokale Installation.

```json
{
  "connect": {
    "side": "local",
    "id": "PROFIL-UUID",
    "organizationId": "LOKALE-ORGANISATIONS-UUID"
  }
}
```

Auf dem Relay `side` auf `cloud` setzen und die dortige Profil-ID verwenden. Dort muss `organizationId` genau der im Cloud-Profil genannten Zahler-ID `payer` entsprechen. Die Befehle auf jeder Installation mit der zugehörigen Auswahl ausführen.

```sh
node cf.mjs providers --home DIR --confirm < AUSWAHL.json
node cf.mjs status --home DIR
```

Die lokale App und ihr dedizierter Markt-Worker erhalten dasselbe Profil unter `/run/secrets/connect`. Beim Cloud-Relay erhält nur die App das Profil. Der Installer setzt `CF_CONNECT_PROFILE` und legt eine Kopie unter `DIR/secrets` ab. Die Profile benötigen ausgehendes HTTPS für das jeweilige Gegenüber. Die Netzwerkfreigabe des Containers allein beschränkt den Zielhost nicht. Falls der lokale Markt-Worker nicht bereit wird, den Fehler beheben und mit `node cf.mjs start --home DIR` erneut starten. Es erfolgt kein Wechsel auf ein Direktkonto.

Nach der Einrichtung die Datei `DIR/connect.json` getrennt schützen. Der laufende Dienst verwendet die eingerichtete Kopie. Erst danach die [Kopplung und den Zahlungseingang](connect.md#freigabe-und-zahlungseingang) bestätigen. Der Status des Dienstes belegt keine Zahlung.

## Wechsel, Abschaltung und Wiederherstellung

Die Abschaltung trennt die Verbindung. Die gebundene Seite bleibt in der Datenbank und in der Sicherung erhalten. Nach der Wiederherstellung startet die Installation ohne Kopplung. Marktkäufe und Direktzugänge bleiben gesperrt. Ein neues Profil für dieselbe Seite kann nach dem Abgleich eingerichtet werden.

Keine neuen Aufträge annehmen. Bei unklarer Antwort den Beleg anhand der Vorgangs-ID abgleichen. Keinen weiteren Kauf absenden. Freigaben auf beiden Seiten widerrufen und offene Vorgänge vollständig abgleichen. Der Installer prüft unmittelbar vor und nach dem Stoppen, ob Aufträge oder Verkäufe offen sind. Ein aktiver Zugang sperrt einen Wechsel des gebundenen Profils.

```sh
node cf.mjs providers --home DIR --disable
node cf.mjs status --home DIR
```

Damit entfallen auch die anderen optionalen Datenquellen. Um sie beizubehalten, stattdessen eine vollständige Auswahl ohne Connect übergeben. Die Abschaltung entfernt die eingerichtete Kopie. Die ursprüngliche Profildatei und die Buchungsbelege bleiben erhalten.

Vor einem Update offene Vorgänge, Reservierungen und die Gültigkeit des aktiven Profils prüfen. Änderungen an der Dienstdefinition oder der aktiven Profilkopie sperren das Update. Bei neuer Epoche das alte Profil nicht übernehmen. Erst die Wiederherstellung und den Zahlungsabgleich abschließen, anschließend für die neue Epoche eigene Profile und Zugänge freigeben. Ein Datenbank-Backup ersetzt keine gesonderte Sicherung der Schlüssel.
