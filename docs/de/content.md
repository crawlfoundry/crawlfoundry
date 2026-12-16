# Eine Seite anhand gespeicherter Belege prüfen

[English](../content.md) · [Einstieg](README.md)

Wähle die Website, öffne **Content** und stelle den Zeitraum oben in der Kopfzeile ein. Beim Wechsel liest die Anwendung gespeicherte Daten. Du kannst ohne Modell, kostenpflichtige Keyword-Abfrage oder Live-Abruf der Website arbeiten.

## Seite finden

- **Geprüfte Seiten** zeigt die URLs aus dem ausgewählten Site Audit. Mit **URL prüfen** findest du einen genauen Pfad oder einen Titel. Prüfdatum, HTML-Befunde und interne Links bleiben beim Zeitraumwechsel gleich.
- **Google-Zielseiten** zeigt die von der Search Console gemeldeten Pfade dieser Website, auch außerhalb des Audits. Liegen bereits vor dem ersten Audit Suchdaten vor, öffnet sich diese Ansicht automatisch. Filtere nach Pfad, Seiten mit Verlusten, gemeinsamen Suchanfragen oder Seiten außerhalb des Prüflaufs.
- Öffne einen Pfad für Klicks, Impressionen, Klickrate und durchschnittliche Position. Google kann eine Suchanfrage für eine URL melden, obwohl der Gesamtwert der Seite fehlt. Ein Strich kennzeichnet diesen Fall. Eine Summe über die Suchanfragen würde die von Google ausgeblendeten Anfragen übergehen.

Klappe **Google Search Console** auf. Dort stehen Property, Abrufdatum, tatsächlicher Messzeitraum, Abdeckung der Tageswerte und Vorzeitraum. Für Google gilt die pazifische Zeit. Gespeicherte Rankings verwenden ihr eigenes Messdatum in UTC. Beide Quellen können unterschiedliche Stichtage haben.

## Empfehlung nachvollziehen

1. Öffne bei sinkenden Klicks oder Positionen die **Suchleistung**. Ein Vergleich braucht zwei direkt aufeinanderfolgende, gleich lange und ungekürzte Zeiträume. Veraltete Suchdaten und frühere Prüfläufe begründen keine aktuelle Empfehlung.
2. Wähle bei einer gemeinsamen Suchanfrage **Seiten vergleichen**. Es zählen nur zusammen gemeldete Suchanfragen und URLs. Prüfe an Titeln, Beschreibungen und Messwerten, ob die Seiten unterschiedliche Fragen beantworten. Eine Überschneidung allein belegt keinen Verlust.
3. Wähle für die Seite oder die einzelne Suchanfrage **Suchchance einplanen**. Das Arbeitspaket hält URL, Zeitraum, Messwerte und Vergleich fest. Der Knopf erscheint bei entsprechender Berechtigung und einem aktuellen, belegbaren Verlust. Fehlen Belege in der gewählten Aufschlüsselung, entfällt die Übernahme. Aus einem technischen Befund kannst du auch ohne Google-Daten ein Arbeitspaket anlegen.
4. Unter **Interne Links** siehst du die gefundenen Verweise. Bei einer verwaisten Seite prüfst du mögliche verlinkende Seiten. Die Vorschläge und Linktexte stammen aus erfassten Pfaden und Seitentiteln. Beurteile vor der manuellen Änderung, ob der Link an der vorgesehenen Stelle hilft.

## Suchergebnisse und Quellen vergleichen

**Suchergebnisse vergleichen** öffnet die gespeicherten Treffer eines Rankings. Alternativ wählst du Keyword, Markt, Sprache, Gerät und bei Bedarf einen Ort. Fehlt die URL, gilt das nur für die gespeicherte Suchtiefe. Die Prüfung gleicht den Suchbegriff wörtlich mit dem erfassten Seitentitel ab und zeigt Fragen aus bis zu fünf vorderen organischen Treffern vor der URL. Ob die Seite diese Fragen beantwortet, bleibt zu prüfen.

**Mit Website-Wissen abgleichen** zeigt das Profil und geprüfte Quellen zum genauen Pfad. Es zählen nur eigene, am heutigen UTC-Tag gültige Einträge. Die Prüfung lädt die Metadaten der Dokumente. Öffne den Eintrag unter **Wissen**, um die Quelle zu lesen und die Aussage zu prüfen.

**Text prüfen** läuft im Browser und verwirft den Text beim Schließen. Ab 120 Wörtern entspricht der Wert dem prozentualen Anteil erfüllter, anwendbarer Kriterien. Nicht messbare Kriterien senken ihn nicht. Eine Zahl ohne Markdown-Link im selben Absatz ist ein Hinweis zur Quellenprüfung. Sie beeinflusst den Wert nicht. Technische Befunde, Textaufbau und gemessene Suchleistung bleiben getrennt.
