# Keyword-Recherche

Die Keyword-Recherche macht aus 1 bis 20 Startbegriffen eine Liste möglicher Keywords für ein Land und eine Sprache. Sie unterstützt Deutsch, Englisch, Französisch und Spanisch. Der Start kostet nichts. Kennzahlen und weitere Quellen werden erst gekauft, wenn du einen Höchstbetrag bestätigst.

Liefert eine Bestellung mehrere Schreibweisen desselben Suchbegriffs, siehst du die Schreibweise mit dem höchsten Suchvolumen und die zugehörigen Werte. Das gilt auch, wenn die Ergebnisse einzeln eintreffen. Die Suchvolumen werden nicht addiert.

## Kostenlose Quellen

Jeder Lauf sammelt zuerst, was schon da ist.

- Gespeicherte Keywords der Website und ihre Kennzahlen der letzten 30 Tage.
- Suchanfragen aus der Search Console mit Klicks, Impressionen, Position und Seite.
- Seitentitel des letzten Site Audits, soweit sie sich wie eine Suchanfrage lesen.
- [Vorschläge](providers.md#keyword-vorschläge) für Fragen, Präpositionen, Zusätze und auf Wunsch jeden Buchstaben des Alphabets. Ein Vorschlag bleibt nur, wenn er zum Startbegriff passt. Läuft der Dienst für den Datenkauf beim Start nicht, endet die Recherche ohne Vorschläge.
- Fragen, die Nutzer auch stellen, und ähnliche Suchen aus gespeicherten Suchergebnissen.

Ohne Startbegriff schlägt die Seite Suchanfragen mit den meisten Klicks und solche auf den Positionen 8 bis 20 vor. Doppelte Einträge, Adressen, reine Zahlen und sehr lange Phrasen fallen weg. Jeder Treffer zeigt, woher er stammt.

## Schnelle Chancen aus deinen Klicks

Ist die Search Console verbunden, zeigt die Tabelle **Deine Klicks**: wie oft Menschen über diese Phrase auf deine Website kamen und wie oft sie gesehen wurde. **Schnelle Chancen** zeigt die Phrasen, bei denen du schon auf den Positionen 4 bis 20 stehst. Wurde deine Website für eine Phrase nie gezeigt, steht dort ein Strich. Ohne Search Console gibt es die Spalte nicht.

## Kostenpflichtige Quellen

Die Trendkurve bleibt auch bei kurzen Reihen sichtbar. Die Prozentzahl vergleicht den jüngsten Monat mit demselben Monat im Vorjahr. Reicht die Reihe nur zwölf Monate zurück, zählt der Monat danach. Zeige auf die Zahl, um beide Monate zu sehen. Fehlen beide oder liegt der Ausgangswert bei null, bleibt die Zahl leer. Beim Sortieren stehen fehlende Werte zuletzt, beim Filtern nach Trend fallen sie weg.

| Quelle            | Was du bekommst                                                                       |
| ----------------- | ------------------------------------------------------------------------------------- |
| Kennzahlen        | Suchvolumen, Schwierigkeit und Klickpreis für bis zu 700 Keywords je Auftrag          |
| Ähnliche Keywords | Verwandte Begriffe und längere Varianten der Startbegriffe oder ausgewählter Keywords |
| Wettbewerber      | Keywords einer anderen Domain oder nur die, die deiner Website fehlen                 |
| KI-Fragen         | Suchanfragen, mit denen KI-Modelle eine Frage zu deinem Thema beantworten             |

KI-Fragen gibt es in der Docker-Installation derzeit nicht. Die Karte „KI-Suchanfragen“ nennt dann den Grund und lässt sich nicht auswählen.

Das Angebot zeigt jede Position und einen Höchstbetrag und gilt 10 Minuten. Du bezahlst den tatsächlichen Betrag, aufgerundet auf ganze Cent und nie mehr als den Höchstbetrag. Das Angebot nennt getrennt, wie viele Kennzahlen fehlen und wie viele älter als 30 Tage sind. Du kannst ältere Werte in der Auswahl oder direkt beim Keyword erneuern. Ab dem Abruf kannst du die Kennzahlen 30 Tage kostenlos wiederverwenden. Das gilt auch, wenn der Anbieter ein älteres Messdatum nennt. Dieses Datum siehst du weiterhin bei den Werten. Bei einem Zeitplan zählt die eingestellte Frist ab dem Abruf.

Wenn dein Team schon Kennzahlen lädt, siehst du nur den Preis für die übrigen Keywords. Läuft der Abruf für alle fehlenden Werte, zeigt dir die Vorschau das an. Bestätigen zwei Personen gleichzeitig oder kurz nacheinander dasselbe Angebot für verwandte Keywords oder die Keywords eines Wettbewerbers, startet nur ein Auftrag.

Aus einer gespeicherten Wettbewerbsanalyse übernimmst du kostenlos die Keywords der normalen Suchtreffer mit dem ursprünglichen Datum. Für eine kostenlose Lückensuche muss auch die Liste deiner Website vollständig sein. Sonst siehst du vor dem Kauf den Preis.

Ein Kauf verwandter Keywords nutzt bis zu 100 Suchbegriffe, aus den Startbegriffen, einer Auswahl oder allen gefilterten Treffern. Der Dialog nennt die verwendeten Begriffe und die, die außen vor bleiben, samt Grund. Mit derselben Auswahl geht es danach mit den nächsten weiter, und was eine Recherche in den letzten 30 Tagen schon geladen hat, wird nicht noch einmal gekauft. Eine Recherche fasst 5.000 Keywords, auch ausgeblendete zählen mit. Kurz vor dieser Grenze fragt ein Kauf weniger Keywords je Begriff ab.

Ein laufender Kauf zeigt, wie viele Abfragen beantwortet und wie viele neue Keywords angekommen sind. Bei 100 Begriffen dauert das einige Minuten, du kannst die Seite so lange schließen. Am Ende siehst du das Ergebnis oder den Grund, warum es keines gibt, und was berechnet wurde. „Nichts berechnet“ erscheint nur, wenn das feststeht.

KI-Fragen stellen jedem Modell eine Frage je Keyword, im größeren Umfang drei, und höchstens 60 je Kauf. Der Dialog zeigt neben dem Höchstbetrag die üblichen Kosten, denn ein Modell braucht selten so viele Suchen und so viel Text, wie der Höchstbetrag abdecken muss.

Das Ergebnis trennt beobachtete Suchanfragen, die das Modell wirklich gesendet hat, von genannten, die es nur vorgeschlagen hat. Ein Modell kann auch antworten, ohne zu suchen. Das kostet ebenfalls Geld und wird nicht automatisch wiederholt.

Geht eine Antwort verloren, zählt der ungeklärte Betrag bis zu 24 Stunden weiter für dein Budget. [Prüfe zuerst die Rechnung](invoice-check.md). Für Kennzahlen, verwandte Keywords und Keywords von Wettbewerbern kannst du dir dann ein neues Angebot für die fehlenden Ergebnisse anzeigen lassen. Es wird nichts automatisch nachbestellt.

Haben alle Klickpreise dieselbe Währung, zeigt der Filter sie an. Wählst du eine Währung, siehst du nur Preise in dieser Währung. Ohne Auswahl gelten die Preisgrenzen für alle Währungen, auch in bestehenden Regeln, gespeicherten Ansichten und über REST und MCP. Beim Import siehst du einen Vorschlag aus der Preisspalte. Korrigiere Zeilen mit anderer Währung vor dem Import. Preise werden nie umgerechnet.

Der Verlauf für Land und Ort zeigt dir, wie viele Keywords du vergleichst. Dafür zählt der jüngste Monat mit Daten. Hat der Vormonat Werte für mehr Keywords, zählt er. Du siehst nur Monate mit Werten für dieselben Keywords. Ältere Reihen zählen weiter zum gesamten Suchvolumen. Ändert sich vor dem Löschen aller Treffer die Anzahl, prüfe die Auswahl erneut.

## Suchtrends

Der Reiter **Suchtrends** zeigt, wann nach einer Phrase gesucht wird. Gib Phrasen ein oder nimm gespeicherte Keywords, prüfe unter **Laden** den Preis und bestätige. Gespeicherte Werte sind kostenlos.

- **Tabelle** nennt Saison, Veränderung zum Vorjahr und wann du loslegen solltest. Sortiert wird im Spaltenkopf, **Bald vorbereiten** zeigt nur, was jetzt oder nächsten Monat ansteht.
- **Zeitplan** legt dieselben Phrasen auf die kommenden Monate: wann vorbereiten, bis wann online, wann die Saison läuft.
- Ein Klick auf eine Phrase öffnet ihr Keyword in der Keyword-Datenbank. Eine nicht gespeicherte Phrase zeigt ihre Zahlen und lässt sich kostenlos übernehmen.

Für den Durchschnitt zählen die gemessenen Monate der letzten zwölf Kalendermonate bis zum letzten Messwert. Sind es weniger, siehst du die Zahl der Monate. Für eine Saison brauchst du zwei Jahre ohne Lücken und in beiden Jahren Suchen.

## Suchvolumen einer Stadt oder Region

Wähle über der Tabelle der Keyword-Datenbank oder einer Recherche einen Ort. Eine Spalte zeigt dann das Suchvolumen dort neben dem nationalen Wert. Auch Trend und Klickpreis gelten dann für den Ort, Schwierigkeit und Suchabsicht immer für das ganze Land. Klickpreise eines Ortes sind in US-Dollar angegeben.

Gekaufte Kennzahlen gelten immer für das ganze Land. Bei einem Keyword mit Ort sind sie in Tabelle und Detailansicht als national gekennzeichnet, und der Export nennt, wofür sie gelten. Selbst für den Ort eingetragene Werte bleiben ohne Kennzeichen.

Ein Abruf umfasst bis zu 1.000 Keywords zu einem Preis, egal ob du eines oder alle lädst. Sammle Keywords deshalb und lade sie zusammen. Vorhandene Werte sind 30 Tage kostenlos. Das Angebot nennt den Höchstbetrag, nicht abrufbare Keywords und solche, die schon unterwegs sind. Sind mehr als 1.000 offen, kommen die meistgesuchten zuerst, und das Angebot nennt, wie viele danach offen bleiben.

Der Abruf wird auch berechnet, wenn Google für den Ort keine oder nur teilweise Werte hat. Danach siehst du, wie viele Keywords keinen lokalen Wert haben, nur mit ähnlicher Schreibweise beantwortet oder nicht geliefert wurden.

- **Nicht abgerufen** heißt, dass für diesen Ort noch niemand gefragt hat.
- **Nicht abrufbar** heißt, dass Google das Keyword nicht annimmt, zum Beispiel wegen eines Sonderzeichens, mehr als 80 Zeichen oder mehr als 10 Wörtern.
- **Kein lokaler Wert** heißt, dass Google für diesen Ort kein Volumen nennt. Das ist keine Null, und der nationale Wert springt nie ein.
- **Nur ähnliche Schreibweise** heißt, dass Google das Keyword nur zusammen mit einer anderen Schreibweise beantwortet.
- **geteilt** kennzeichnet Keywords, für die Google einen gemeinsamen Wert nennt. Die Summe zählt ihn einmal.

Lokales Suchvolumen gibt es für Deutsch und Englisch, und es braucht einen eigenen Zugang für gekaufte Daten. Über Connect und in der Cloud wird es noch nicht angeboten.

## Themen und Priorität

Position und Verlauf stammen aus den Google-Messungen am Desktop für das gewählte Land. Es zählt die letzte Messung, auch wenn deine Website darin fehlt. Zeige auf die Prozentzahl neben der Nachfragekurve, um Anfangs- und Endmonat zu sehen. Kurve und Schwierigkeit bleiben auch ohne Suchvolumen sichtbar.

Unter **Ergebnisseiten** zeigen Liste und Detail die neueste Messung für denselben Ort und dasselbe Gerät. Bei unlesbaren Treffern kann deine Position unbekannt bleiben. Du siehst auch, wenn Google die Suche geändert hat. Ein Stern markiert Archivmonate für das ganze Land ohne Gerätebezug, auch im Verlauf für einen Ort. Wählst du beide Geräte, kaufst du je Suchbegriff, Land und Sprache nur einen Verlauf.

Keywords mit gemeinsamen Wortstämmen bilden Themen. Die Chance reicht von 0 bis 100 und verbindet Suchvolumen (50 %), geringe Schwierigkeit (35 %) und deine eigene Position (15 %, die Positionen 4 bis 20 zählen am meisten). Ab 70 ist sie hoch, ab 40 mittel, darunter niedrig. Die Seite nennt auch den nächsten Schritt, zum Beispiel eine Seite verbessern oder neue Inhalte anlegen.

## Speichern und aufbewahren

Enthält ein Treffer neben importiertem Suchvolumen auch gekaufte Linkwerte, reicht der Import allein für den Export dieses Treffers nicht aus. Das gilt auch auf deiner eigenen Installation.

Gespeicherte Keywords landen samt gekauften Kennzahlen in der Keyword-Datenbank. Du übernimmst ausgewählte Keywords oder alle Treffer des aktuellen Filters, ohne die, die du wieder herausnimmst. Ein Keyword, das dort schon steht, behält Thema, Tags, Status, Zielseite und Notiz. Es bekommt nur die Liste und die Beobachtung in den Rankings dazu, wenn du sie auswählst. Das geht für Deutsch und Englisch. Für Französisch und Spanisch gibt es den CSV-Export.

In der Keyword-Datenbank rufst du Kennzahlen für bis zu 1.000 ausgewählte Keywords auf einmal ab. Die Kaufvorschau nennt den Höchstbetrag für den ganzen Abruf, und eine Bestätigung genügt. Dahinter stehen Aufträge zu höchstens 100 Keywords. Kann ein Auftrag nicht starten, etwa weil das Guthaben aufgebraucht ist, werden die übrigen nicht berechnet und du kannst sie neu prüfen.

Eine Website behält ihre 100 neuesten Recherchen. Ältere werden beim Start einer neuen gelöscht, solange kein Auftrag offen ist. Unter „Frühere Recherchen“ gibst du einer Recherche einen Namen oder heftest sie an. Bis zu 50 angeheftete bleiben, auch wenn sie älter sind.

Löschst du eine Recherche, ein Keyword, eine Liste oder eine Ansicht, liegt sie 30 Tage im [Papierkorb](closing.md) und wird dann endgültig gelöscht. Fügst du ein gelöschtes Keyword in dieser Zeit wieder hinzu, kommen seine Kennzahlen, Positionen, Listen und Tags zurück. Beträge und Belege bleiben für die Rechnungsprüfung erhalten, ohne Suchbegriffe oder Antworten. Bestellungen und Belege sieht nur, wer die Website bearbeiten darf.

## KI-Fragen im Eigenbetrieb

Eine Docker-Installation bietet derzeit keine KI-Fragen an, auch nicht mit verbundenem OpenRouter-Konto. Der Dienst, der die Daten für die Keyword-Recherche kauft, öffnet den Schlüssel für KI-Modelle bewusst nicht. KI-Sichtbarkeit und Agenten nutzen dein OpenRouter-Konto weiterhin.
