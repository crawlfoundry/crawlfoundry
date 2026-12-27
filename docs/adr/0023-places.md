# Offline place search · Ortssuche ohne Internet

Status · Accepted · Angenommen

## English

The server ships a filtered [GeoNames](../licenses/geonames.txt) snapshot. A shared, compressed index keeps searches independent of suppliers and avoids a database import per installation. Only public place data is cached. Each request reads saved results with the website's permissions. Postal coordinates can differ from a town center. A match never confirms a measurement.

Updates require a new package. Run `node tools/places.mjs <directory>` with the pinned Node version and the four local archives DE.zip, AT.zip, CH.zip and cities500.zip. The index includes Latin alternate names from 120,000 residents and uses administrative codes where no postal names are available.

## Deutsch

Der Server liefert einen gefilterten Datenstand von [GeoNames](../licenses/geonames.txt) mit. Ein gemeinsamer komprimierter Index macht die Suche unabhängig von Anbietern und erspart jeder Installation einen Datenbankimport. Nur öffentliche Ortsdaten bleiben im Speicher. Gespeicherte Treffer liest jede Anfrage mit den Rechten der Website. Postleitzahlen können andere Koordinaten haben als die Ortsmitte. Kein Treffer bestätigt eine Messung.

Für neue Daten ist ein neues Paket nötig. Starte `node tools/places.mjs <Verzeichnis>` mit der festgelegten Node-Version und den vier lokalen Archiven DE.zip, AT.zip, CH.zip und cities500.zip. Der Index enthält lateinische Nebennamen ab 120.000 Einwohnern und verwendet Verwaltungscodes, wo Namen aus den Postleitzahllisten fehlen.
