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

Für neue Labs-Käufe muss die Installation Keyword-Daten freigeben. Wettbewerber und Lücken brauchen zusätzlich die Domain-Übersicht mit mindestens der angeforderten Zeilenzahl. Vor jedem Versand prüft der Dienst das ursprüngliche Konto, die Freigabe, den Tarif, den Wechselkurs und die Reservierung für den aktuellen UTC-Tag. Bei Entzug oder Profilwechsel bleiben belegte Teilergebnisse erhalten. Für weitere Käufe ist ein neues Angebot erforderlich.

Der KI-Fanout stellt je Startbegriff eine neutrale Frage (kompakt) oder drei (erweitert). Die Matrix führt dieselbe Suchphrase bei unterschiedlicher Herkunft getrennt. `GET /fanout-models` gibt die Herkunft je Modell als `queryOrigin` an.

- **Beobachtet** (`observed`, Zelle `ok`, Quelle `fanout`) erfordert den Suchtext einer abgeschlossenen Werkzeugaktion. Meldet das Modell nur die Anzahl, bleibt die Zelle `not_exposed`. Ohne Suche bleibt sie `no_search`. Beide Fälle lösen keine bezahlte Nachfrage aus.
- **Vom Modell genannt** (`stated`, Quelle `fanout_stated`) bezeichnet vorgeschlagene Suchanfragen. Gemini formuliert sie in einer strukturierten Antwort ohne Websuche.

### OpenRouter-Modelle für den Fanout

Mit einem OpenRouter-Schlüssel stehen die beiden Standardmodelle in `fanoutStandard` zur Auswahl. Die übrigen Einträge der Anbieter-Einstellungen erweitern diese Liste nicht. Pro Frage und Modell wird höchstens eine kostenpflichtige Anfrage gesendet. Schlüssel gelangen nie in den Prompt.

| Modell und offizielle Preisangaben                                                        | Eingabe / Ausgabe in USD je Million Token | Obergrenze je Frage in USD |
| ----------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------- |
| [GPT-6 Luna](https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints)             | 0,10 / 0,50                               | 1,9146                     |
| [Gemini 3.8 Flash](https://openrouter.ai/api/v1/models/google/gemini-3.8-flash/endpoints) | 0,75 / 3,75                               | 0,831972192                |

Die [Tarifberechnung](../../packages/core/src/providers/fanout-openrouter.ts) reserviert vorsorglich den vollen Kontext je Modellrunde samt möglichen Schreibkosten für den Cache. Luna berücksichtigt den Zuschlag für langen Kontext, höchstens drei [Exa-Suchen](https://openrouter.ai/docs/guides/features/server-tools/web-search) im Modus `auto` zu je 0,007 USD und eine [abschließende Modellrunde](https://openrouter.ai/docs/guides/features/server-tools). Gemini erhält eine Runde mit bis zu 400 Ausgabe-Token. Die [Preisfilter](https://openrouter.ai/docs/guides/routing/provider-selection) begrenzen die Tokenpreise und erlauben keine zusätzliche Pauschale pro Anfrage. Das Angebot rechnet mit dem hinterlegten Wechselkurs in Cent um. Auch ein Wechsel von Zugang oder Tarif bei gleichem Centbetrag erfordert ein neues Angebot.

Verwende einen eigenen OpenRouter-Workspace ohne [BYOK](https://openrouter.ai/docs/guides/overview/auth/byok) und ohne [erzwungene Plugins](https://openrouter.ai/docs/guides/features/plugins). Beides kann außerhalb der kalkulierten Preise weitere Kosten auslösen. Der [Schlüsseltest](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) kann diese Einstellungen nicht bestätigen. Hinterlege hier keinen Verwaltungsschlüssel. Die [Routing-Metadaten](https://openrouter.ai/docs/api/api-reference/responses/create-a-response) können BYOK erst nach Versand erkennen. Bei fehlendem oder widersprüchlichem Beleg bleibt die Buchung zur Klärung offen. Vergleiche sie vor einem weiteren Kauf mit der Rechnung. Bereits versandte Schritte werden beim Wiederanlauf nicht erneut bestellt.

Preise laufen über den gemeinsamen Preisweg mit dem einen Aufschlag des Vertriebswegs: keiner im Eigenbetrieb, 40 % für Connect, 50 % in der Cloud. Selbst betriebene Installationen zahlen den Anbieterpreis, umgerechnet mit dem hinterlegten Kurs. Angebote in Cloud und Connect antworten mit `unavailable`, bis die Recherche ein Guthaben hat.

## Ablauf der Aufträge

Bestätigte Aufträge und das Sammeln der Autovervollständigung laufen im Worker, nie im App-Prozess. Die Bestätigung reiht den Auftrag und sein Wecksignal in einer Transaktion ein. Der Worker nimmt fällige Aufträge in fairer Reihenfolge über die Organisationen: höchstens zwei gleichzeitig je Organisation, zwei Sammelläufe der Autovervollständigung und vier Aufträge je bezahltem Anbieter für die Installation. Ein Auftrag läuft höchstens 30 Minuten und fünf Versuche.

Unmittelbar vor dem Versand prüft der Worker das Keyword-Modul und die Schreibrechte der Person, die den Kauf bestätigt hat. Er vermerkt die Anfrage dauerhaft und verlängert dabei die Lease. Bei einer Übernahme sendet der nächste Worker bereits vermerkte Anfragen nie erneut.

Bei DataForSEO Labs prüft der Worker die [Antwortfelder](https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live/) einschließlich Auftrags-ID, Pfad, gesendeter Parameter, Suchmarkt, Ergebnismengen und Kosten. Ist die Antwort unvollständig oder widersprüchlich, kann der Worker über die kostenlose [Auftragsliste](https://docs.dataforseo.com/v3/dataforseo_labs/id_list/) einmalig einen eindeutigen Beleg suchen. Dieser kann den Rechnungsbetrag bestätigen. Verlorene Ergebnisse bleiben ungemessen. Der Auftrag endet bei belegten Kosten ohne Lieferung mit `failed` oder bei Teillieferung mit `partial`.

Fehlt ein eindeutiger Beleg, bleibt der Auftrag `unresolved`. Die Recherche stoppt weitere Käufe und KI-Erweiterungen in diesem Auftrag. Bereits gelieferte Suchanfragen bleiben nutzbar. Der Höchstbetrag der offenen Anfrage bleibt im Anbieterbuch der Installation und zählt 24 Stunden gegen das Auftragsbudget. Danach endet die Budgetreservierung. `maintain status` zeigt seit mehr als einer Stunde ungeklärte Aufträge unter `discoveryAlerts`.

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
