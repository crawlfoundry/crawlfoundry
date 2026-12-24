# Keyword-Recherche

Die Keyword-Recherche macht aus 1 bis 20 Startbegriffen eine Liste möglicher Keywords für ein Land und eine Sprache. Sie unterstützt Deutsch, Englisch, Französisch und Spanisch. Der Start kostet nichts. Kennzahlen und weitere Quellen werden erst gekauft, wenn du einen Höchstbetrag bestätigst.

## Kostenlose Quellen

Jeder Lauf sammelt zuerst, was schon da ist.

- Gespeicherte Keywords der Website und ihre Kennzahlen der letzten 30 Tage.
- Suchanfragen aus der Search Console mit Klicks, Impressionen, Position und Seite.
- Seitentitel des letzten Site Audits, soweit sie sich wie eine Suchanfrage lesen.
- [Vorschläge](providers.md#keyword-vorschläge) für Fragen, Präpositionen, Zusätze und auf Wunsch jeden Buchstaben des Alphabets. Ein Vorschlag bleibt nur, wenn er zum Startbegriff passt. Läuft der Dienst für den Datenkauf beim Start nicht, endet die Recherche ohne Vorschläge.
- Fragen, die Nutzer auch stellen, und ähnliche Suchen aus gespeicherten Suchergebnissen.

Ohne Startbegriff schlägt die Seite Suchanfragen mit den meisten Klicks und solche auf den Positionen 8 bis 20 vor. Doppelte Einträge, Adressen, reine Zahlen und sehr lange Phrasen fallen weg. Jeder Treffer zeigt, woher er stammt.

## Kostenpflichtige Quellen

| Quelle            | Was du bekommst                                                                       |
| ----------------- | ------------------------------------------------------------------------------------- |
| Kennzahlen        | Suchvolumen, Schwierigkeit und Klickpreis für bis zu 700 Keywords je Auftrag          |
| Ähnliche Keywords | Verwandte Begriffe und längere Varianten der Startbegriffe oder ausgewählter Keywords |
| Wettbewerber      | Keywords einer anderen Domain oder nur die, die deiner Website fehlen                 |
| KI-Fragen         | Suchanfragen, mit denen KI-Modelle eine Frage zu deinem Thema beantworten             |

KI-Fragen gibt es in der Docker-Installation derzeit nicht. Die Karte „KI-Suchanfragen“ nennt dann den Grund und lässt sich nicht auswählen.

Das Angebot zeigt jede Position und einen Höchstbetrag und gilt 10 Minuten. Du bezahlst den tatsächlichen Betrag, aufgerundet auf ganze Cent und nie mehr als den Höchstbetrag. Kennzahlen der letzten 30 Tage werden nicht noch einmal gekauft, und eine Wettbewerbsanalyse aus der Domain-Übersicht wird kostenlos wiederverwendet.

Bei KI-Fragen trennt das Ergebnis beobachtete Suchanfragen, die das Modell wirklich gesendet hat, von genannten, die es nur vorgeschlagen hat. Ein Modell kann auch antworten, ohne zu suchen. Das kostet ebenfalls Geld und wird nicht automatisch wiederholt.

Geht eine Antwort verloren, bleibt der Auftrag offen und stoppt weitere Käufe dieses Laufs. Der Höchstbetrag zählt bis zu 24 Stunden weiter. [Prüfe die Rechnung](invoice-check.md), statt noch einmal zu kaufen.

## Themen und Priorität

Keywords mit gemeinsamen Wortstämmen bilden Themen. Die Chance reicht von 0 bis 100 und verbindet Suchvolumen (50 %), geringe Schwierigkeit (35 %) und deine eigene Position (15 %, die Positionen 4 bis 20 zählen am meisten). Ab 70 ist sie hoch, ab 40 mittel, darunter niedrig. Die Seite nennt auch den nächsten Schritt, zum Beispiel eine Seite verbessern oder neue Inhalte anlegen.

## Speichern und aufbewahren

Gespeicherte Keywords landen samt gekauften Kennzahlen in der Keyword-Datenbank. Das geht für Deutsch und Englisch. Für Französisch und Spanisch gibt es den CSV-Export.

Eine Website behält ihre 20 neuesten Läufe. Ältere werden beim Start eines neuen gelöscht, solange kein Auftrag offen ist. Beträge und Belege bleiben für die Rechnungsprüfung erhalten, ohne Suchbegriffe oder Antworten. Bestellungen und Belege sieht nur, wer die Website bearbeiten darf.

## KI-Fragen im Eigenbetrieb

Eine Docker-Installation bietet derzeit keine KI-Fragen an, auch nicht mit verbundenem OpenRouter-Konto. Der Dienst, der die Daten für die Keyword-Recherche kauft, öffnet den Schlüssel für KI-Modelle bewusst nicht. KI-Sichtbarkeit und Agenten nutzen dein OpenRouter-Konto weiterhin.
