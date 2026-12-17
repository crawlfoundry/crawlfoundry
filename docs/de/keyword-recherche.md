# Keyword-Recherche

[English](../keyword-discovery.md) · [Webvorschläge](autocomplete.md) · [Käufe](../adr/0005-seo-purchases.md)

Die Keyword-Recherche macht aus 1 bis 20 Startbegriffen eine Liste von Kandidaten für einen Markt und eine Sprache (Deutsch, Englisch, Französisch oder Spanisch). Jede Recherche wird im Workspace mit einer Nummer gespeichert, lässt sich wieder öffnen und um weitere Startbegriffe erweitern. Jeder Kandidat behält seine Herkunft: Quelle, Startbegriff, Erweiterungsgruppe, KI-Prompt und Modell oder die Wettbewerber-Domain.

## Kostenlose Quellen

Der Start einer Recherche sammelt sofort und ohne Kosten:

- **Gespeicherte Keywords** des Workspaces im selben Markt, die den Startbegriff enthalten. Ihre frischen Kennzahlen (30 Tage) werden übernommen.
- **Search-Console**-Suchanfragen des Workspaces mit dem Startbegriff, wenn das Search-Console-Modul aktiv ist.
- **Site-Audit**-Seitentitel des letzten Audits, an Trennzeichen geteilt.
- **Autovervollständigung** in Gruppen: Basis, Fragewörter der Sprache, Präpositionen, Modifikatoren und auf Wunsch das Alphabet. Der Ablauf im App-Prozess fragt die eingerichtete Quelle höchstens viermal pro Sekunde und speichert jede Antwort 7 Tage in einem Cache der Installation. Der Schlüssel ist ein Hash aus Quelle, gefaltetem Begriff, Markt und Sprache. Er enthält keinen Workspace und keine Person. Fehlgeschlagene Abrufe markieren die Quelle als teilweise, der Rest der Recherche läuft weiter.
- **Ähnliche Fragen** speichern die Suchergebnis-Messungen noch nicht. Die Quelle meldet `not_stored`.

Der Start einer Recherche sendet die Erweiterungen der Startbegriffe an die eingerichtete Vorschlagsquelle. Live-Vorschläge beim Tippen nutzen einen eigenen Endpunkt nur mit dem Basisabruf, denselben Cache und höchstens 30 ungecachte Abrufe pro Person und Minute. Die Oberfläche muss das Ziel zeigen, bevor sie getippten Text sendet.

Vor jedem Kauf werden Kandidaten bereinigt: Dubletten samt Umlaut-Schreibweisen (ä = ae), Dubletten der Startbegriffe, reine Zahlen, Adressen, schlüsselähnliche Zeichenketten und Begriffe über 80 Zeichen oder 10 Wörter.

## Käufe

Bezahlte Erweiterungen nutzen den Kaufweg aus [ADR 0005](../adr/0005-seo-purchases.md): ein Angebot mit Positionen und verbindlichem Höchstbetrag, eine Bestätigung, die Höchstbetrag und Preisversion wiederholt, und ein Beleg in der Auftragsliste. Ein Angebot läuft nach 10 Minuten ab. Ein geänderter Anbietertarif macht es ungültig.

| Art          | Abruf beim Anbieter                                                                            | Höchstbetrag (DataForSEO-Listenpreis)       |
| ------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Kennzahlen   | `keyword_overview`, bis 700 Kandidaten je Auftrag                                              | 0,012 USD + 0,00012 USD je Keyword          |
| Verwandte    | `related_keywords`, `keyword_suggestions` je Startbegriff, `keyword_ideas` je 20 Startbegriffe | 0,012 USD + 0,00012 USD je Zeile des Limits |
| Wettbewerber | `ranked_keywords` oder `domain_intersection` (Lücken)                                          | 0,012 USD + 0,00012 USD je Zeile des Limits |
| KI-Fanout    | eine Antwort mit Websuche je Prompt und Modell                                                 | der Höchstbetrag des Modells je Anfrage     |

Kennzahlen der letzten 30 Tage werden nie erneut gekauft. Ein Keyword ohne Daten gilt ebenfalls als gemessen. Eine Wettbewerber-Analyse, die die Domain-Übersicht in den letzten 30 Tagen gekauft hat, wird kostenlos übernommen. Die Wettbewerber-Domain wird als öffentlicher Domainname geprüft und nur an DataForSEO gesendet, nie selbst abgerufen.

Der KI-Fanout stellt jedem gewählten Modell je Startbegriff eine neutrale Frage (kompakt) oder drei (erweitert), mit der eingebauten Websuche. OpenAI, Gemini und Anthropic melden ihre Suchanfragen. Diese werden Kandidaten. OpenRouter und Perplexity melden Quellen, aber keinen Suchtext, ihre Zellen zeigen `not_exposed`. Antworten sind Daten: Sie ändern nie, was der Ablauf tut, und kein Schlüssel steht in einem Prompt. Jede Anfrage reserviert ihren Höchstbetrag auf dem Installationslimit des Anbieters, bevor sie gesendet wird, und rechnet danach die gemeldeten Kosten ab.

Selbst betriebene Installationen zahlen den Anbieterpreis, umgerechnet mit dem hinterlegten Kurs, ohne Aufschlag. Cloud-Kanäle werden noch nicht angeboten.

## Budget

Jede Organisation hat ein monatliches Recherche-Budget, 50 €, solange Inhaber oder Admins es nicht ändern. Eine Bestätigung, die das verbleibende Budget überschreiten würde, wird abgelehnt. Bestätigungen einer Organisation laufen nacheinander, so können zwei Mitglieder den letzten Rest nicht doppelt nutzen. Die Installationslimits der Anbieter gelten zusätzlich.

## Themen und Chance

Themen entstehen kostenlos aus gemeinsamen Wortstämmen und Wortpaaren, mit Umlaut-Faltung und Stoppwörtern. Begriffe, die in den meisten Kandidaten vorkommen, meist der Startbegriff, bilden kein Thema. Jedes Thema zeigt Größe, Summe des Suchvolumens, mittlere Schwierigkeit und einen Chancenwert.

Der Chancenwert (0 bis 100) gewichtet Suchvolumen (50 %), Leichtigkeit als 100 minus Schwierigkeit (35 %) und die eigene Position (15 %: Positionen 4 bis 20 zählen am meisten, die Top 3 am wenigsten). Ab 70 gilt er als hoch, ab 40 als mittel, sonst als niedrig, und er nennt die nächste Aktion: Kennzahlen laden, verteidigen, Seite optimieren, Inhalt erstellen, Inhalt planen oder beobachten.

## Schnittstelle

Die Endpunkte liegen unter `/api/v1/workspaces/{workspaceId}/keyword-discovery`. Sie nehmen nur JSON-Bodys an, lehnen Query-Strings ab und verlangen die Sitzungs- und Zugriffs-Header der App. Der typisierte Client ist `apps/web/src/keyword-discovery-api.ts`.
