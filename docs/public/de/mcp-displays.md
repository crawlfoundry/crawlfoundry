# Anzeigen und Anleitungen im Chat

Manche verbundenen Programme zeigen neben der Textantwort Diagramme, Tabellen und Knöpfe. Über dieselbe Verbindung erhält dein Agent Anleitungen. Du musst dafür nichts zusätzlich einrichten.

## Kurze Anzeigen in der App

Der [Website-Chat](chat.md#eine-zahl-prüfen) nutzt kompakte Fassungen der zwölf Anzeigen mit Diagramm und bis zu fünf Zeilen. Der kostenpflichtige Zeitplan gehört nur zu den Anzeigen verbundener Programme. Prüfe unten Datum und Quelle. Bleibt die Anzeige leer, prüfe Zeitraum, Filter und Zugriff.

Auf den Karten für Keywords und Suchergebnisse steht ein Strich für einen fehlenden Wert. Wenn du dir die Karte vorlesen lässt, hörst du „unbekannt“.

Mit **In der Tabelle zeigen** übernimmst du den vorgeschlagenen Filter für die offenen Rankings derselben Website. Die übrigen Filter bleiben erhalten. Die Karte kann keine Links öffnen, Daten ändern oder etwas kaufen. Die folgenden Aktionen gelten für verbundene Programme.

## Anzeigen

| Anzeige                | Was sie zeigt                                                                                       | Was du darin tun kannst                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Einkauf                | Posten, kostenlos Vorhandenes, Höchstpreis, Guthaben und Budget                                     | Für den Betrag auf dem Knopf kaufen oder nicht                           |
| Zeitplan mit Kosten    | Was wann gemessen wird, höchstens je Lauf, je Monat und bis zum Ende, was automatisch gewählt wurde | Für den Betrag auf dem Knopf einrichten oder nicht                       |
| Überblick              | Die Kennzahlen einer Website nach Bereich und was schon gekauft ist                                 | Den Zeitraum wechseln                                                    |
| Keywords               | Keywords mit Suchvolumen, Schwierigkeit und Position, Verteilungen und Themen                       | Sortieren, Status setzen, in eine Liste legen, Kennzahlen holen, löschen |
| Rankings               | Verlauf, Gewinner und Verlierer, einzelne Keywords, konkurrierende eigene Seiten                    | Zeitraum und Kennzahl wechseln, ein Keyword öffnen, neu messen           |
| Lokale Rankings        | Eine Karte mit der Position an jedem Punkt und wer dort vorne steht                                 | Zwischen Position und Änderung wechseln, einen Punkt öffnen, neu messen  |
| KI-Sichtbarkeit        | Fragen und Assistenten nebeneinander, Anteil an den Nennungen, Antworten und Quellen                | Nach Lücken filtern, eine Aufgabe anlegen, die Fragen neu stellen        |
| Seite                  | Alles, was über eine Seite bekannt ist                                                              | Weitere Teile laden, eine Aufgabe anlegen, die Seite nachprüfen          |
| Website-Audit          | Health Score, was ihn bewegt hat, Befunde und Seiten                                                | Einen Befund öffnen, eine Aufgabe anlegen, Seiten nachprüfen             |
| Ergebnis einer Aufgabe | Was ein Agent abgibt, mit dem Text vorher und nachher                                               | Mit einer Anweisung zurückgeben. Freigeben kannst du in der App          |
| Bericht                | Den Bericht, wie er entstehen würde, in drei Darstellungen und den Farben der Agentur               | Kapitel und Darstellung wählen, als Entwurf speichern                    |
| Domain                 | Traffic, Keywords und Links je Monat neben dem Vorjahr                                              | Die Kennzahl wechseln, Verluste eines Monats ansehen                     |
| Suchergebnisse         | Eine gespeicherte Ergebnisseite, ihr Verlauf und deine Seite neben den ersten zehn Treffern         | Kostenlos vergleichen, Gliederungen ansehen, eine Aufgabe anlegen        |

### Wo sie funktionieren

Du kannst die Anzeigen bedienen, wenn dein Programm MCP Apps unterstützt. Andernfalls erhältst du dieselben Angaben als Text.

### Was eine Anzeige darf

- Eine Anzeige hat keine eigenen Rechte und keine Zugangsdaten. Jeder Knopf bittet das Programm, ein Werkzeug aufzurufen, mit den Rechten der Verbindung. Fehlt das Recht, erscheint der Knopf nicht.
- Gekauft wird nur mit dem Knopf, der den Betrag nennt, und nur die Vorschau, die du siehst. Budget und Freigabe gelten wie immer. Manche Programme reichen einen Klick ohne weitere Rückfrage durch.
- **Neu messen** zeigt zuerst Posten, Höchstpreis und Guthaben. Gemessen wird erst, wenn du den Betrag bestätigst. Was noch frisch ist, wird nicht noch einmal gekauft. Lokale Rankings lassen sich so für ein gespeichertes Raster neu messen.
- Eine Anzeige lädt nichts von anderen Adressen und verbindet sich mit nichts. Text aus Websites, Suchen und KI-Antworten erscheint immer als Text, nie als Teil der Seite.
- Berichte werden als Entwurf gespeichert. Keine Anzeige verschickt E-Mails oder veröffentlicht etwas.

Mit der Adresse `?tools=compact` kommen nur die sofort geladenen Werkzeuge mit einer Anzeige.

## Anleitungen

Eine Anleitung führt einen Agenten durch einen Auftrag: welche Werkzeuge in welcher Reihenfolge, was Geld kostet und wann er einen Menschen fragt. Was in der SEO gilt, steht im eingebauten Wissen, die Anleitungen verweisen darauf. Sie gehören zu Crawl Foundry und stehen unter dessen Lizenz AGPL-3.0.

| Anleitung                       | Auftrag                                      |
| ------------------------------- | -------------------------------------------- |
| `crawlfoundry-keyword-research` | Von der Idee zur gespeicherten Keyword-Liste |
| `crawlfoundry-competitor-gap`   | Lücken zu Wettbewerbern finden und schließen |
| `crawlfoundry-page-update`      | Eine Seite überarbeiten                      |
| `crawlfoundry-audit`            | Das Audit abarbeiten                         |
| `crawlfoundry-traffic-drop`     | Einen Rückgang mit Belegen erklären          |
| `crawlfoundry-monthly-report`   | Den Monatsbericht als Entwurf vorbereiten    |
| `crawlfoundry-link-gap`         | Links finden und verlorene zurückholen       |
| `crawlfoundry-ai-visibility`    | Von KI-Assistenten genannt werden            |
| `crawlfoundry-tasks`            | Die Aufgaben des Action Centers abarbeiten   |

Sag den Auftrag in deinen Worten, etwa „Bereite den Monatsbericht für November vor“.

### Drei Wege zu einer Anleitung

1. **Mit der Verbindung.** Programme, die Skills über eine Verbindung lesen können, erhalten die Anleitungen deiner Installation automatisch.
2. **Aus dem Wissen.** Jedes Programm kann sie mit dem Werkzeug `seo_knowledge` lesen, Ansicht `skill`. Bitte den Agenten um die Anleitung mit ihrem Namen.
3. **Als Plugin**, für Programme, die nur installierte Skills kennen. Es enthält die Anleitungen, die Verbindung bleibt ein eigener Schritt.

```bash
claude plugin marketplace add crawlfoundry/crawlfoundry
claude plugin install crawlfoundry@crawlfoundry

codex plugin marketplace add crawlfoundry/crawlfoundry
```

Für andere Programme kopierst du die Ordner aus `packages/knowledge/plugin/skills` in deren Ordner für Skills. Nutze je Programm nur einen Weg, sonst steht jede Anleitung doppelt da.
