# Freigegebene Marktdaten übernehmen

Eine Agentur kann erworbene Domain- und Linkdaten für eine bestimmte Website bereitstellen. Jede Übernahme speichert eine eigene Kopie. Die Übernahme aus dem lokalen Katalog löst keine externe Abfrage und keine Zahlung aus.

## In der Anwendung

1. Wähle die aufnehmende Website. Öffne in der [Domain-Übersicht](domain-uebersicht.md), im Wettbewerb oder bei den [Backlinks](backlinks.md) die Zieldomain. Wähle Land, Sprache, Gerät und gegebenenfalls den genauen Standort. Stelle oben den Zeitraum so ein, dass er den Stichtag enthält.
2. Wähle **Domain-Daten abrufen** oder **Linkdaten abrufen**. Bei fehlender Freigabe oder reinem Lesezugang erscheint der jeweilige Knopf nicht.
3. Prüfe Quelle, Stichtag und Zeilenzahl. Wähle **Messstand übernehmen**. Ein vorhandener Beleg bietet **Gespeicherten Stand öffnen**. Bei unklarer Rückmeldung prüft die Anwendung zuerst den gespeicherten Stand.
4. Optional kannst du mit **Passende Linkdaten suchen** oder **Passende Domain-Daten suchen** einen zweiten Stand auswählen. Beide müssen zur selben Domain, zum selben Markt und zum selben Stichtag gehören. Prüfe, wie viele Stände neu hinzukommen, und bestätige mit **Auswahl übernehmen**. Jeder Stand hat einen eigenen Beleg. Fehlt einer, bleibt der andere erhalten. Prüfe vor dem erneuten Versuch die Anzahl bereits gespeicherter Stände.

Der Hinweis **Vom Betreiber bereitgestellt** trennt diese Messungen von [selbst importierten Dateien](marktimport.md). Beide lassen sich mit der jeweiligen Quelle und Abdeckung auswerten. Nur vergleichbare Stände dienen als Vorher-Nachher-Vergleich. Eine Teilmenge von 42 Keywords mit einer einzigen gelieferten Zeile erlaubt keine Aussage zum Rest.

## Als Betreiber vorbereiten

Verwende nur Material, das dauerhaft für die Website gespeichert werden darf. Dazu gehört der Zugriff später berechtigter Mitglieder und separat freigeschalteter Leser. Das Ende der Freigabe verhindert weitere Übernahmen. Bereits gespeicherte Kopien bleiben bis zur Löschung erhalten. Widerrufe außerdem den Zugriff auf Eingabedateien, wenn sich die Berechtigung ändert.

Lege im Installationsordner die Datei `market-library.json` als UTF-8 ohne BOM an. Sie darf nur dem Betreiber zugänglich sein (Modus 0600). In der lokalen Entwicklungsinstallation gehört sie neben `google.json` in den privaten Ordner `CrawlFoundry/developer`. Starte diese Installation nach Änderungen neu.

Das Beispiel enthält fiktive IDs und eine Teilmenge. Verwende die tatsächlichen IDs der Organisation, der aufnehmenden Website und ihrer Kundengruppe. Gib jeder Freigabe eine eigene UUID. `expiresAt` ist der letzte zulässige Zeitpunkt als exklusive Grenze in UTC-Millisekunden. `keepCopy` bestätigt das Recht zur dauerhaften Speicherung. In die Messstände gehören keine Zugangsdaten.

```json
[
  {
    "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
    "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
    "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
    "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
    "keepCopy": true,
    "expiresAt": 1893456000000,
    "bodies": [
      {
        "kind": "domainSnapshot",
        "domain": "shop.example",
        "date": "2026-10-12",
        "origin": "snapshot",
        "market": {
          "market": "AT",
          "language": "de",
          "engine": "google",
          "device": "mobile",
          "location": "Wien"
        },
        "source": "Index A",
        "sourceVersion": "1",
        "depth": 20,
        "partial": true,
        "total": 42,
        "rows": [
          {
            "phrase": "Rosen",
            "organic": [{ "position": 9, "url": "https://shop.example/rosen" }]
          }
        ]
      }
    ]
  }
]
```

Pro Datei sind bis zu 500 Messstände und 32 MiB erlaubt. Ein Messstand umfasst höchstens 2.000 Zeilen und 2 MiB. Es gelten die [beiden JSON-Formate](marktimport.md#json). Datum, Gerät und Markt müssen belegt sein. Teile eine unvollständige Lieferung als solche mit. Lasse das intern gesetzte Feld `delivery` weg. Zwei Veröffentlichungen mit identischer Quelle, Version, Herkunft, Domain, Markt, Tiefe, Art und Stichtag für dieselbe Zuweisung weist der Controller vor dem Wechsel ab. Eine gelöschte Kopie wird unter derselben Freigabe und unverändertem Inhalt nicht erneut angeboten.

## In einer verwalteten Installation aktivieren

Füge `"marketLibrary":true` in die [vollständige Quellenauswahl](../../deploy/templates/providers.md) ein. Der folgende Aufruf ist für eine Installation mit ausschließlich lokalem Katalog gedacht. Er ersetzt alle bisherigen optionalen Datenquellen. Wenn du bereits andere Quellen nutzt, übergib stattdessen die vollständige private Datei über die Standardeingabe.

```sh
printf '%s' '{"marketLibrary":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Der Controller prüft die Eingabe, bindet eine Kopie an Installation und Adresse und stellt sie nur dem Anwendungsdienst bereit. Der Katalog öffnet keinen externen Netzweg. Nach Änderungen den Quellensatz erneut einrichten. Zum Deaktivieren die vollständige Auswahl ohne den Katalog einspielen. Bei ausschließlich lokalem Katalog genügt `providers --home DIR --disable`. Die ursprünglich bereitgelegte Eingabedatei bleibt unter deiner Kontrolle.

## Optional aus einer lizenzierten Quelle abrufen

Prüfe zuerst die gespeicherten Messstände. Ist eine Quelle eingerichtet, siehst du ihren Hostnamen im Dialog. Erst **Domain-Daten für 0 € abrufen und speichern** oder **Linkdaten für 0 € abrufen und speichern** sendet Zieldomain, Markt und Zeitraum für dieses Modul. Gespeichert wird der neueste passende Stand, auch bei einer Teillieferung. Fehlt ein Treffer, bleiben die bisherigen Daten erhalten. Das zweite Modul braucht eine eigene Bestätigung. Beim Öffnen oder Filtern erfolgt kein externer Abruf.

Verwaltete Installationen brauchen `"external":true` und `"marketLibrary":true` in der vollständigen Auswahl. In der privaten Freigabe oben kann das folgende Feld `bodies` ergänzen oder ersetzen. Verwende pro Website und Modul höchstens eine HTTPS-Quelle. Erzeuge für jede Freigabe ein eigenes zufälliges Geheimnis. Die Quelle muss Abfragen ohne Zusatzkosten und die dauerhafte Speicherung erlauben. Zugangsdaten gehören ausschließlich in die private Konfiguration. Zum Wechsel das Geheimnis bei der Quelle erneuern und die Konfiguration erneut anwenden.

```json
{
  "gateway": {
    "origin": "https://archive.example",
    "bearer": "REPLACE_WITH_RANDOM_PRIVATE_TOKEN",
    "kinds": ["domainSnapshot", "marketLinks"],
    "maximumCents": 0
  }
}
```

[Quelldienst und Protokoll](../market-source.md) verwenden einen festen Pfad und schließen kostenpflichtige Antworten aus. Ein App-Prozess verwendet bis zu acht Abrufe 60 Sekunden lang erneut. Für denselben Inhalt unter derselben Freigabe bleibt der gespeicherte Beleg auch nach einem Neustart gültig. Eine Löschung sperrt die erneute Übernahme desselben Stands. Nach Verdrängung aus dem Zwischenspeicher oder Neustart kann ein neuer Abruf die Quelle erneut kontaktieren. Einkäufe sind über diesen Weg ausgeschlossen.
