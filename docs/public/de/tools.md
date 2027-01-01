# Jede Domain prüfen

Unter **Werkzeuge** prüfst du jede Domain, Marke oder Frage, ohne vorher eine Website anzulegen. Eine Organisation bezahlt die Prüfung und behält das Ergebnis.

| Werkzeug            | Antwort                                                                     |
| ------------------- | --------------------------------------------------------------------------- |
| **Backlink-Check**  | Wer auf die Domain verlinkt, mit welchem Text und auf welche Seite          |
| **KI-Checker**      | Welche gespeicherten KI-Antworten zu einem Thema die Domain nennen          |
| **Markencheck**     | Was KI-Systeme über eine Marke sagen und ob deine Angaben stimmen           |
| **Prompt Explorer** | Wie KI-Systeme oder deine Modelle eine Frage beantworten und wen sie nennen |

## Eine Prüfung starten

1. Gib eine Domain, Marke oder Frage ein. Markt und Sprache werden nach der Domain vorgeschlagen und lassen sich ändern.
2. Wähle den Umfang. Der Dialog zeigt jeden Teil mit Höchstpreis, wer bezahlt und was kostenlos wiederverwendet wird.
3. Bestätige. Vorher wird nichts gekauft.

Während die Prüfung läuft, kannst du die Seite verlassen. Endet sie vorzeitig, bleiben die gelieferten Teile erhalten und nur sie werden berechnet. Mit einem eigenen [Anbieterkonto](providers.md) des Betreibers rechnet der Anbieter direkt ab. Die Prüfung zählt dann zusammen mit allen anderen Abrufen in das Limit dieses Kontos.

Ein noch aktuelles Ergebnis öffnet kostenlos: Links und Live-Antworten 7 Tage lang, gespeicherte KI-Antworten 30 Tage lang. Verlorene Links sind ein eigener Teil. Ohne ihn steht im Ergebnis, dass sie nicht geprüft wurden.

Der KI-Checker berechnet eine Suche auch dann einmal, wenn sie keine Treffer ergibt. Du kannst das Ergebnis 30 Tage lang kostenlos wieder öffnen. Sind die Ergebnisse unlesbar oder meldet der Anbieter Treffer und liefert keine, wird dein reserviertes Guthaben wieder frei. Solange der Ausgang offen ist, bleibt der Betrag reserviert.

Beim Markencheck siehst du „Nicht vom Guthaben abgebucht“ für eine fehlende Antwort erst nach der Abrechnung über dein Guthaben. Rechnet der Anbieter direkt mit dir ab, prüfe seine Rechnung.

Im KI-Checker kannst du auch Antworten ohne Quellen lesen. Fehlen Angaben zur Reichweite, zählt die Zahl der Nennungen. Gleiche Zahlen ergeben denselben Platz. Die Markenprüfung zeigt, wer deine Marke nennt und ob die Frage deine Marke schon enthielt.

Läuft dieselbe Prüfung schon, kannst du sie kostenlos öffnen. Startet sie erst nach deinem Angebot, öffnest du sie beim Bestätigen auch dann kostenlos, wenn sie schon fertig ist. Umfasst die laufende Prüfung weniger Teile oder Zeilen, warte auf das Ergebnis und erweitere sie dann. Mit **Trotzdem neu prüfen** erhältst du ein eigenes Angebot, das du bestätigen musst. Ist der Verkauf gesperrt, siehst du das im Angebot.

Im Prompt-Explorer legt die gewählte Website die Domain fest. Du kannst einen anderen Markennamen eingeben. Für eine andere Domain wähle **Ohne Website**. Fehlen Antworten, sind für eine eigene Prüfung nur die fehlenden Systeme ausgewählt. Beim Markencheck fragst du alle gewählten Systeme erneut. Die Stimmung im Web bleibt 30 Tage aktuell. Für die direkten Antworten gelten weiterhin sieben Tage.

Der KI-Checker zeigt für Google und ChatGPT getrennt, wie oft Antworten mit Quellen deine Website nennen. Für die Reichweite zählen nur Google-Suchen. Du siehst auch, wie viele Antworten keine Quelle nennen und wie viele nicht übernommen wurden.

### Gefundene Fragen

Im **Prompt Explorer** wählst du unter **Gefundene Fragen** eine frühere Themenprüfung aus. Mit Website siehst du deren Prüfungen, ohne Website die der Organisation. Die gleiche Liste steht im KI-Checker. Das Lesen und Filtern kostet nichts.

Für jede Antwort siehst du, ob deine Marke mit Link, ohne Link oder gar nicht genannt wird. Es zählen die aktuellen Schreibweisen und Ausnahmen der Website. Ohne eigene Schreibweisen gilt die häufigste Marke deiner gespeicherten Fragen. Bei einer unabhängigen Prüfung muss die Domain genau einer zugänglichen Website der Organisation und gegebenenfalls des Kunden entsprechen.

Ein Link allein zählt nicht als Nennung. Fehlt der Text oder könnte der Name im gekürzten Teil stehen, siehst du **Noch unbekannt** mit Grund. Fehlen Quellen, kann die Marke genannt sein und der Link offenbleiben. Bei Wettbewerbern siehst du die Domains der beobachteten Marken, deren Namen im gespeicherten Text stehen. Ein abgeschnittenes Wort am Ende zählt nicht als Nennung.

Filtere nach Nennung und Wettbewerber und exportiere die Auswahl. In REST (`GET /ai-checks/{check}/questions` und `/export`) und MCP (`ai_checks_get`, `questions` und `export`) verwendest du dafür `brandStatus` (`with_link`, `without_link`, `not_mentioned`, `unknown`) und `competitor` (Domain). `mentioned` beschreibt den Text, `cited` die Quellen und `brandReason` den Grund für einen offenen Befund.

Die Balken vergleichen die Fragen je Plattform. Bei Google siehst du monatliche Suchen, bei ChatGPT geschätzte Anfragen. Ein fehlender Wert bleibt unbekannt.

Wähle die Fragen aus, die du beobachten willst. Das geht auch bei Antworten ohne Quellen. Wähle eine Website, die du in derselben Organisation bearbeiten darfst, und bestätige die Anzahl, etwa mit **3 Fragen beobachten**. Markt und Sprache der Prüfung bleiben erhalten. Eine Frage von beiden Plattformen steht nur einmal im Dialog. **Nur speichern** startet keine Messung. Ein laufender Zeitplan kann die Fragen beim nächsten Mal mitmessen.

## Backlink-Check lesen und erweitern

Das Datum zeigt den ältesten Teil. Du kannst die Prüfung sieben Tage lang kostenlos öffnen, auch nach der Übernahme in eine Website oder nach einem Monatswechsel. In dieser Zeit verlängerst du mit **Mehr laden** nur die gewählten Listen. Die Reihenfolge der ersten Seite bleibt erhalten. Nach sieben Tagen siehst du mit **Neu prüfen** einen neuen Preis.

Die stärksten Links und die Domains mit den meisten Links stehen zuerst. Fehlt die Übersicht, bleiben bezahlte Listen sichtbar. Für die Stärke zählen nur bewertete Domains. Ein fehlender Rang bleibt offen. Eine Domain kann auch dann Linkkraft weitergeben, wenn einzelne Links das nicht tun. Der Anteil bezieht sich auf Domains mit bekannten Angaben. Die Übersicht allein liefert einen Mindestwert. Du kannst die Liste exportieren, sobald alle Seiten geladen sind. Bei einem Fehler lade sie zuerst erneut.

**Einzelne Links** wechselt von den Domains zu jedem geladenen Link. Wähle einen, dann liest du den Titel der Seite und den Text rund um den Link und siehst, wo er auf der Seite steht und ob sein Ziel noch antwortet. Bei älteren Prüfungen kann davon etwas fehlen.

Die Sammelprüfung ordnet Werte zuerst der genauen Seitenadresse zu. Eine verkürzte Adresse zählt nur, wenn sie zu genau einem Ziel passt. Mehrdeutige Werte bleiben offen.

## Eigene KI-Antworten kostenlos auswerten

Im KI-Check siehst du bei den Fragen einmal, wie viele Antworten keine Quelle nennen. Fehlen alle Quellen, kannst du die Antworten trotzdem aufklappen.

Unter dem **Markencheck** steht **Aus deinen KI-Antworten**. Wähle eine Website und eine Marke. Du siehst, wie oft jedes KI-Modell die Marke in den gespeicherten Antworten nennt, und öffnest die Belege. Das kostet nichts und stellt keine neue Frage. Unter dem **KI-Checker** zeigen dieselben Antworten, wie oft sie auf die Domain der Website oder auf eine andere verlinken. Beide Bereiche erscheinen, sobald du die KI-Sichtbarkeit einer Website sehen darfst.

## Ergebnisse wiederfinden und übernehmen

**Frühere Prüfungen** zeigt, was gekauft wurde. Hast du Zugriff auf alle Websites der Organisation, siehst du alle Prüfungen, sonst nur deine eigenen. Kunden sehen keine. Die einzelnen Zeilen bleiben 183 Tage, die Kennzahlen in der Liste 36 Monate.

Zum Kaufen brauchst du Bearbeitungsrechte. Eine Website braucht die Organisation dafür nicht. Deine eigene laufende Prüfung kannst du abbrechen. Verwalter können eine Prüfung löschen. Der Beleg bleibt und nichts wird erstattet.

Eine geprüfte Domain kannst du in eine Website der Organisation übernehmen. Die Linklisten kommen kostenlos mit und bleiben dort lesbar, auch wenn du die Prüfung später löschst. Rufst du dort später neue Daten ab, kosten sie wieder, und du siehst vorher den Preis. Eine lange Liste zeigt die ersten 10.000 Zeilen. Der Export enthält alle. Verlorene Links bleiben in der Prüfung. Lässt sich ein Teil nicht übernehmen, siehst du, welcher und warum.

Die Prüfungen laufen auch über Connect. Du siehst vorher den Höchstpreis.

## Prüfungen über REST und MCP

Wähle zuerst eine freigegebene Website. Ihre Rechte, Grenzen und ihr Mandat gelten auch dann, wenn du eine andere Domain prüfst. Die REST-Pfade in der Tabelle beginnen mit `/api/v1/sites/{siteId}`.

| Aufgabe                                | REST                                  | MCP                                        |
| -------------------------------------- | ------------------------------------- | ------------------------------------------ |
| Preise und Zahler für KI-Antworten     | `GET /ai/tools/terms?checkKind=brand` | `ai_visibility_get` mit `view=check_terms` |
| Preise und Zahler für Links            | `GET /domain-checks/rates/current`    | `backlinks_get` mit `view=check_terms`     |
| Marke, Thema oder Frage prüfen         | `POST /ai/tools/preview`              | `ai_preview` mit `action=tool`             |
| Links prüfen oder weitere Zeilen laden | `POST /domain-checks/previews`        | `backlinks_preview` mit `action=check`     |

Für den KI-Checker wählst du `mentions` mit Domain, Thema und bis zu 100 Zeilen. Der Marken-Check `brand` nimmt vier Fragen, bis zu zwölf Fakten, die gewünschten Assistenten und auf Wunsch die Stimmung im Netz entgegen. Mit `prompt` vergleichst du Antworten auf eine Frage. Für einen Marken-Check oder eine Frage darf die Domain leer bleiben. Setze sie dazu auf `null`.

So sieht die Vorschau für eine Frage aus. Für MCP ergänzt du `action` mit dem Wert `tool`.

```json
{
  "market": "DE",
  "language": "de",
  "target": {
    "kind": "prompt",
    "domain": null,
    "brand": "Garten",
    "question": "Welche Gärtnerei liefert Rosen?",
    "engines": ["chatgpt"]
  }
}
```

Für die Linkprüfung kannst du mit `modules` je Liste eine eigene Zeilenzahl angeben. Lass dann `parts` und `rows` auf der obersten Ebene weg. Für die Wörter vor und nach einem Link wählst du bei `backlinks_list` die Ansicht `checked` und das Feld `detail`.

Eine Vorschau kauft nichts. Nur mit Kaufrecht und passendem Mandat kann `purchases_confirm` die gespeicherte Vorschau einlösen. Außerhalb des Mandats entscheidet eine Person. Frühere KI-Prüfungen findest du kostenlos mit `ai_checks_get`. Gib für Prüfungen einer Website ihre `websiteId` an. Mit `view=page`, `check`, `module` und `page` liest du vollständige Antworten ab Seite 1. Für einzelne Fragen heißt der Teil `promptAnswers`. Über REST nutzt du `GET /api/v1/organizations/{organizationId}/ai-checks/{check}/pages/{module}/{page}`.

Für bereits gespeicherte Antworten genügen `ai_visibility_get` mit `view=brand_report` und `ai_answers` mit `view=cited_domains`. Beide sind kostenlos.
