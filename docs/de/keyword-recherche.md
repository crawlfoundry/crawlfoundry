# Keyword-Recherche

[English](../keyword-discovery.md) · [Webvorschläge](autocomplete.md) · [Käufe](../adr/0005-seo-purchases.md)

Die Keyword-Recherche macht aus 1 bis 20 Startbegriffen eine Liste von Kandidaten für einen Markt und eine Sprache (Deutsch, Englisch, Französisch oder Spanisch). Jede Recherche wird im Workspace mit einer Nummer gespeichert, lässt sich wieder öffnen und um weitere Startbegriffe erweitern. Jeder Kandidat behält seine Herkunft: Quelle, Startbegriff, Erweiterungsgruppe, KI-Prompt und Modell oder die Wettbewerber-Domain.

## Kostenlose Quellen

Der Start einer Recherche sammelt sofort und ohne Kosten:

- **Gespeicherte Keywords** des Workspaces im selben Markt, die den Startbegriff enthalten. Ihre frischen Kennzahlen (30 Tage) werden übernommen.
- **Search-Console**-Suchanfragen, die zu einem Startbegriff passen: Jedes Wort des Startbegriffs kommt als Wortstamm oder als Wortanfang mit mindestens fünf Buchstaben vor, oder der Startbegriff steht zusammengeschrieben darin („autofotografie“ zu „Auto Fotograf“). Sie stammen aus den gespeicherten Suchanfragezeilen oder, ohne diese, aus dem Bericht, den die Search-Console-Seite zeigt. Jeder Kandidat behält Klicks, Impressionen, durchschnittliche Position und seine beste Seite in der Herkunft. Ohne Daten meldet die Quelle `not_stored`.
- **Site-Audit**-Seitentitel des letzten Audits. Ein Titel ist kein Keyword: Es bleiben nur Teile, die wie eine Suche klingen (an jedem Trennzeichen geteilt, zwei bis vier Wörter, keine Handlungsaufforderung wie „buchen“ oder „Kontakt“, keine Marke, die auf vielen Seiten steht), und sie müssen zu einem Startbegriff passen.
- **Autovervollständigung** in Gruppen: Basis, Fragewörter der Sprache, Präpositionen, Modifikatoren und auf Wunsch das Alphabet. Der Worker fragt die eingerichtete Quelle höchstens viermal pro Sekunde für die ganze Installation, gemeinsam mit den Live-Vorschlägen, und speichert jede Antwort 7 Tage in einem Cache der Installation. Der Schlüssel ist ein Hash aus Quelle, gefaltetem Begriff, Markt und Sprache. Er enthält keinen Workspace und keine Person. Fehlgeschlagene Abrufe markieren die Quelle als teilweise, der Rest der Recherche läuft weiter.
- **Ähnliche Fragen und verwandte Suchen** der neuesten gespeicherten Ergebnisseite jedes gespeicherten Keywords, das zu einem Startbegriff passt. Ergebnisseiten speichern beides seit 2026-12. Ohne solche Seite meldet die Quelle `not_stored`, die nächste Rankingprüfung füllt sie.

Die Autovervollständigung behält nur Vorschläge, die zu ihrem Startbegriff passen: Jedes Wort des Startbegriffs kommt vor, oder der größte Teil des zusammengeschriebenen Startbegriffs („auto fotografie kurs“, „autofotograf hamburg“). Google weicht bei langen Wörtern auf kürzere Anfänge aus, so liefert „autofotografie b“ etwa „autofoto booth london“. Solche Ausweichtreffer fallen weg.

Der Start einer Recherche sendet die Erweiterungen der Startbegriffe an die eingerichtete Vorschlagsquelle. Live-Vorschläge beim Tippen nutzen einen eigenen Endpunkt nur mit dem Basisabruf, ab drei Zeichen, denselben Cache und höchstens 30 ungecachte Abrufe pro Person und Minute. Der Browser wartet eine Tipppause ab und fragt den Server, nie Google. Siehe [Webvorschläge](autocomplete.md).

`GET /search-console` bietet kostenlose Einstiege ohne Startbegriff: die 25 Suchanfragen mit den meisten Klicks und die 25 mit den meisten Impressionen auf Position 8 bis 20. `GET /competitors` nennt bekannte Wettbewerber der Website kostenlos: im Brain genannt, für Rankings festgelegt, in den neuesten gespeicherten Ergebnislisten gefunden (Top 20, letzte 60 Tage) oder in einer Domain-Analyse untersucht, jeweils mit Herkunft, den gespeicherten Keywords, bei denen er auftaucht, und wie viele davon auch die eigene Website rankt. Plattformen wie soziale Netzwerke, Video- und Bildseiten bleiben draußen.

Vor jedem Kauf werden Kandidaten bereinigt: Dubletten samt Umlaut-Schreibweisen (ä = ae), Dubletten der Startbegriffe, reine Zahlen, Adressen, schlüsselähnliche Zeichenketten und Begriffe über 80 Zeichen oder 10 Wörter.

## Käufe

Bezahlte Erweiterungen nutzen den Kaufweg aus [ADR 0005](../adr/0005-seo-purchases.md): ein Angebot mit Positionen und verbindlichem Höchstbetrag, eine Bestätigung, die Höchstbetrag und Preisversion wiederholt, und ein Beleg in der Auftragsliste. Ein Angebot läuft nach 10 Minuten ab. Ein geänderter Anbietertarif macht es ungültig.

| Art          | Abruf beim Anbieter                                                                            | Höchstbetrag (DataForSEO-Listenpreis)       |
| ------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Kennzahlen   | `keyword_overview`, bis 700 Kandidaten je Auftrag                                              | 0,012 USD + 0,00012 USD je Keyword          |
| Verwandte    | `related_keywords`, `keyword_suggestions` je Startbegriff, `keyword_ideas` je 20 Startbegriffe | 0,012 USD + 0,00012 USD je Zeile des Limits |
| Wettbewerber | `ranked_keywords` oder `domain_intersection` (Lücken)                                          | 0,012 USD + 0,00012 USD je Zeile des Limits |
| KI-Fanout    | eine Antwort mit Websuche je Prompt und Modell                                                 | der Höchstbetrag des Modells je Anfrage     |

Verwandte Keywords und der KI-Fanout erweitern auch ausgewählte Kandidaten (`keys`) statt der Startbegriffe. Jedes ausgewählte Keyword wird einzeln bepreist, das Angebot nennt sie in `subjects`, und jedes Ergebnis nennt es als Herkunft („verwandt mit X“). Jeder gekaufte Kandidat behält den Kauf in seiner Herkunft (`order`). So filtert die Liste nach Kauf und zählt Kandidaten je Kauf.

Kennzahlen der letzten 30 Tage werden nie erneut gekauft. Ein Keyword ohne Daten gilt ebenfalls als gemessen. Eine Wettbewerber-Analyse, die die Domain-Übersicht in den letzten 30 Tagen gekauft hat, wird kostenlos übernommen. Die Wettbewerber-Domain wird als öffentlicher Domainname geprüft und nur an DataForSEO gesendet, nie selbst abgerufen.

Der KI-Fanout stellt den Standardmodellen je Startbegriff eine neutrale Frage (kompakt) oder drei (erweitert), mit der eingebauten Websuche. Zwei Arten von Suchanfragen kommen zurück und werden nie vermischt:

- **Beobachtet** (Zelle `ok`, Kandidatenquelle `fanout`): Suchen, die das Modell ausgeführt hat. OpenAI, Gemini und Anthropic melden sie direkt. Über OpenRouter meldet die Responses-API mit dem Server-Werkzeug `openrouter:web_search` sie für Modelle von OpenAI, Anthropic, xAI und DeepSeek.
- **Vom Modell genannt** (Zelle `stated`, Kandidatenquelle `fanout_stated`): Gemini sucht über OpenRouter, meldet aber nur die Anzahl. Deshalb wird es in einer einzigen Anfrage ohne Suche per strukturierter Ausgabe gefragt, welche Suchen es stellen würde. Modelle anderer Hersteller werden zuerst mit Suche gefragt und fallen auf genannte Suchanfragen zurück, wenn kein Suchtext kommt. Die Fanout-Matrix führt beobachtete und genannte Zeilen getrennt, auch für denselben Begriff.

`GET /fanout-models` nennt die Herkunft je Modell in `queryOrigin`: `observed`, `stated`, `observed_or_stated` oder `none` (Perplexity). Ein OpenRouter-Höchstbetrag deckt die Suchanfrage und eine Nachfrage ohne Suche. Antworten sind Daten: Sie ändern nie, was der Ablauf tut, und kein Schlüssel steht in einem Prompt. Jede Anfrage reserviert ihren Höchstbetrag auf dem Installationslimit des Anbieters, bevor sie gesendet wird, und rechnet danach die gemeldeten Kosten ab.

### OpenRouter-Modelle für den Fanout

Der Fanout fragt immer genau ein Standardmodell je Hersteller über OpenRouter: `openai/gpt-6-luna` (ChatGPT) und `google/gemini-3.8-flash` (Gemini). Sie folgen den Verbraucher-Standards des Registers der KI-Sichtbarkeit (`VISIBILITY_MODEL_DEFAULTS`) und stehen fest in `fanoutStandard`. Eine Modellwahl gibt es nicht. Ohne OpenRouter-Schlüssel wird kein Fanout angeboten. Weitere erlaubte Modelle in den Anbieter-Einstellungen dienen der KI-Sichtbarkeit, nicht der Recherche.

Geprüft gegen die Modellliste von OpenRouter und echte Anfragen am 2026-12-17. Preise in USD je Million Eingabe- und Ausgabe-Token, dazu die Suchgebühr je Anfrage.

| Modell                       | Suchanfragen | Preis         | Kosten einer Frage (gemessen)      |
| ---------------------------- | ------------ | ------------- | ---------------------------------- |
| `openai/gpt-6-luna`          | beobachtet   | 0,10 / 0,50   | nicht gemessen, günstigstes OpenAI |
| `anthropic/claude-haiku-5.5` | beobachtet   | 0,10 / 0,50   | 0,013 USD                          |
| `google/gemini-3.8-flash`    | genannt      | 0,825 / 4,125 | 0,0003 USD                         |
| `openai/gpt-5.2` (erlaubt)   | beobachtet   | 1,75 / 14     | 0,033 bis 0,039 USD                |
| `x-ai/grok-4.7` (optional)   | beobachtet   | 2 / 6         | 0,053 USD                          |

Die übrigen Modelle wurden nur zum Vergleich gemessen.

Preise laufen über den gemeinsamen Preisweg mit dem einen Aufschlag des Vertriebswegs: keiner im Eigenbetrieb, 40 % für Connect, 50 % in der Cloud. Selbst betriebene Installationen zahlen den Anbieterpreis, umgerechnet mit dem hinterlegten Kurs. Angebote in Cloud und Connect antworten mit `unavailable`, bis die Recherche ein Guthaben hat.

## Ablauf der Aufträge

Bestätigte Aufträge und das Sammeln der Autovervollständigung laufen im Worker, nie im App-Prozess. Die Bestätigung reiht den Auftrag und sein Wecksignal in einer Transaktion ein. Der Worker nimmt fällige Aufträge in fairer Reihenfolge über die Organisationen: höchstens zwei gleichzeitig je Organisation, zwei Sammelläufe der Autovervollständigung und vier Aufträge je bezahltem Anbieter für die Installation. Ein Auftrag läuft höchstens 30 Minuten und fünf Versuche.

Jede bezahlte Anfrage schreibt unmittelbar vor dem Versand eine dauerhafte Absicht, nachdem erneut geprüft wurde, dass das Keyword-Modul an ist und die Person, die bestätigt hat, im Workspace noch schreiben darf. Die Absicht verlängert auch die Lease. Verliert ein Worker seine Lease oder bricht ab, übernimmt der nächste Worker den Auftrag und sendet eine Anfrage mit Absicht nie erneut. Eine Anfrage mit Beleg behält ihre Kosten. Eine Anfrage ohne Beleg macht den Auftrag `unresolved`: Es wird nichts erneut gesendet, ihr Höchstbetrag bleibt 24 Stunden gegen die Grenzen gehalten und bleibt im Anbieterbuch der Installation. Nach 24 Stunden endet die Sperre. `maintain status` zeigt ungeklärte Aufträge, die älter als eine Stunde sind, dem Betreiber als `discoveryAlerts`. DataForSEO-Live-Endpunkte und KI-Anbieter bieten keine Belegabfrage je Anfrage, daher werden diese Aufträge nicht automatisch abgeglichen.

Der Betrag eines Auftrags ist die Summe der bestätigten Anbieterkosten in EUR, einmal je Auftrag auf ganze Cent aufgerundet und nie über dem bestätigten Höchstbetrag.

## Grenzen

Käufe zählen gegen die registrierten Grenzen der Installation (`billing.budget`): je Installation, Person, Organisation, Kunde, Workspace oder Host, in Cent oder Aufträgen, täglich, dauerhaft oder parallel. Es gibt kein eigenes Recherche-Budget. Jede Organisation startet mit der Standard-Monatsgrenze der Grenzen-Definition (50,00 EUR), die Inhaber und Admins selbst erhöhen, senken oder aufheben (siehe [Monatsgrenze](kundenabrechnung.md#monatsgrenze)). `GET /budget` zeigt die Geldgrenzen, die für die Person gelten, ihren Verbrauch, wann sie zurückgesetzt werden und ob die Person sie ändern darf (`canRaise`). Ein Angebot nennt die Grenze, die es stoppt (`blocking`). Bestätigungen nehmen die gemeinsamen Sperren in der Reihenfolge jedes Kaufs, so können zwei Mitglieder den letzten Rest nicht doppelt nutzen. Die Installationslimits der Anbieter gelten zusätzlich.

## Aufbewahrung

Ein Workspace behält seine 20 neuesten Recherchen. Die 21. löscht die ältesten Recherchen ohne offene Arbeit. Eine Recherche lässt sich löschen, solange kein Auftrag eingereiht ist, läuft oder noch Geld hält. Angebote werden eine Stunde nach Ablauf gelöscht. Angebote sind auf 20 und Live-Vorschläge auf 30 je Person und Minute begrenzt.

## Speichern

Speichern übernimmt die gewählten Kandidaten in die Keywords des Workspaces. Gekaufte Kennzahlen kommen als importierte Messung mit dem Kaufdatum mit, kostenlos, weil der Rechercheauftrag schon bezahlt hat. Ein Keyword mit neuerer oder abweichender Messung behält seinen Verlauf. Die Antwort nennt, wie viele Keywords Kennzahlen erhalten haben. Gespeicherte Keywords unterstützen Deutsch und Englisch. Eine französische oder spanische Recherche speichert nichts und antwortet mit `reason: language_unsupported`. Nutze dort den CSV-Export.

## Themen und Chance

Themen entstehen kostenlos aus gemeinsamen Wortstämmen und Wortpaaren, mit Umlaut-Faltung und Stoppwörtern. Begriffe, die in den meisten Kandidaten vorkommen, und Teile eines Startbegriffs („auto“ und „fotografie“ von „autofotografie“) benennen kein Thema. Jedes Thema zeigt Größe, Summe des Suchvolumens, mittlere Schwierigkeit und einen Chancenwert.

Der Chancenwert (0 bis 100) gewichtet Suchvolumen (50 %), Leichtigkeit als 100 minus Schwierigkeit (35 %) und die eigene Position (15 %: Positionen 4 bis 20 zählen am meisten, die Top 3 am wenigsten). Ab 70 gilt er als hoch, ab 40 als mittel, sonst als niedrig, und er nennt die nächste Aktion: Kennzahlen laden, verteidigen, Seite optimieren, Inhalt erstellen, Inhalt planen oder beobachten.

## Schnittstelle

Die Endpunkte liegen unter `/api/v1/workspaces/{workspaceId}/keyword-discovery`. Sie nehmen nur JSON-Bodys an, lehnen Query-Strings ab und verlangen die Sitzungs- und Zugriffs-Header der App. Der typisierte Client ist `apps/web/src/keyword-discovery-api.ts`.
