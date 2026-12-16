# Backlinks prüfen

[English](../backlinks.md)

Öffne **Backlinks** für die gewünschte Website. Unter **Website-Links** liegen ihre gespeicherten Listen. Unter **Domain-Importe** wählst du einen [importierten Messstand](marktimport.md) nach Domain, Markt und Zeitraum. Beide Ansichten werten vorhandene Daten aus. Sie starten keine neue Messung.

## Vom Überblick zum Beleg

1. Wähle die Domain, einen Host, ein Verzeichnis oder eine einzelne Seite. Die Zeitraumwahl begrenzt Erstfunde und Verluste. Früher gefundene aktive Verweise bleiben sichtbar. Bei Website-Listen endet der Zeitraum am Stichtag der Liste. Für Domain-Importe gilt das aktuelle Zeitfenster der Kopfzeile.
2. Öffne eine Zahl im Linkverlauf oder eine Gruppe, etwa eine verweisende Domain oder einen Linktext. Die Konzentration auf eine Domain zeigt auch die Zahl verschiedener Quellseiten. Mehrere Linktexte auf einer einzigen Seite zählen dort als eine Quellseite.
3. Wähle unter **Einzelne Links** eine **Quellseite**. Prüfe Quelle, Stichtag, Abdeckung, Linkattribut sowie Quell- und Zieladresse. Mit **Nur diese Quellseite** oder **Nur diese Zielseite** wechselst du zu allen passenden Verweisen der gewählten Auswertung. Der Filter gleicht die vollständige Adresse ab.

Über **Domain-Übersicht** → **Backlinks** öffnest du **Zuerst gesehen**, **Verloren**, **Verweisende Domains**, **Linktexte**, **Zielseiten** oder **Links zu 404 oder 410**. Der gewählte Import, Markt, Gerät und Zeitraum bleiben erhalten. Im Einzelbeleg zeigen **Nur diese verweisende Domain** und **Nur dieser Linktext** alle passenden Verweise im gewählten Bereich, einschließlich datierter Verluste. Die Domain muss mit dem vollständigen Hostnamen übereinstimmen. Fehlende Linktexte bilden eine eigene Gruppe.

## Welche Links verdienen eine Prüfung?

- **404 oder 410**. Klappe die Liste der betroffenen Zielseiten auf. Ziele mit mehr betroffenen Quellseiten stehen weiter oben. Wähle ein Ziel, um auch abweichende oder fehlende Befunde zu sehen. Meldet eine Quelle HTTP 404 und eine andere HTTP 200 für dieselbe Adresse, prüfe beide Belege vor einer Änderung. Bei Website-Links führt der HTTP-Beleg zum gespeicherten Site Audit mit eigenem Prüfzeitpunkt.
- **Verlorene Links im oberen Drittel**. Die Auswahl zeigt datierte Verluste mit importiertem Autoritätswert über zwei Dritteln des jeweiligen Skalenmaximums. Prüfe auf der Quellseite, ob der frühere Verweis noch zum Inhalt passt. Werte unterschiedlicher Skalen bleiben getrennt. Ein fehlender Wert bleibt unbekannt.

## Was belegen die Zahlen?

Bei **Stände vergleichen** zählt die Tabelle die aktiven Verweise. Die Unterschiede darunter zählen jede Kombination aus Quell- und Zieladresse einmal. Zwei verschiedene Linktexte für dasselbe Paar bleiben als zwei Belege sichtbar. Ein fehlender Eintrag in einer Liste belegt kein Verlustdatum. Bei Teilauszügen bleibt die Änderung offen.

**Verweisende Domains vergleichen** zeigt Hosts, die nur in einem der Stände vertreten sind. Wechselt ein Link die Quellseite auf demselben Host, ändert sich das URL-Paar und die verweisende Domain bleibt erhalten. Öffne die Domain und dann eine Quellseite für den Beleg aus dem jeweiligen Stand. Bei Importen müssen Domain, Markt, Sprache, Gerät, Ort, Quelle, Version, Bereitstellungsweg und Herkunft übereinstimmen.

**CSV exportieren** enthält die gefilterten Zeilen in der gewählten Reihenfolge. **Auswahl exportieren** beschränkt den Export auf die markierten Zeilen. Quelle, Stichtag und Größe des gespeicherten Stands bleiben in beiden Fällen erhalten. Ein einzelner exportierter Link aus einem Teilauszug von fünf aus 91 Datensätzen trägt weiterhin die Zahlen fünf und 91. Wenn die Gesamtzahl eines Teilauszugs fehlt, bleibt das Feld leer.
