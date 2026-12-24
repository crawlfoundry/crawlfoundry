# KI-Sichtbarkeit

Die KI-Sichtbarkeit zeigt, ob KI-Modelle deine Marke nennen und deine Website zitieren. Du kannst Antworten von Hand erfassen, ein Modell einmal fragen oder Fragen nach Zeitplan wiederholen. Fragen, erfasste Antworten und Berichte funktionieren ohne Anbieter.

## Eine Frage stellen

1. Öffne **Prompt Explorer** und trage Frage, Marke, Markt und Sprache ein. Wähle die Anbieter.
2. **Preis prüfen** zeigt Schätzung, Höchstbetrag und Wechselkurs. Das Angebot gilt höchstens fünf Minuten und nur für diese Auswahl.
3. Bestätige. Die Antworten erscheinen nebeneinander mit den Quellen, die sie zitieren.
4. **Als Prompt ins Tracking speichern** behält Frage und Antworten ohne zweiten Kauf.

**Modell abfragen** wiederholt eine Frage im Tracking einmal. Eine Website umfasst bis zu 200 Fragen im Tracking. Antworten über die Schnittstelle eines Anbieters können von denen in seiner App abweichen.

## Alle Fragen nach Zeitplan messen

Ein Zeitplan je Website umfasst alle beobachteten Fragen und alle gewählten Anbieter. Anlegen, ändern, anhalten, von Hand starten und löschen kann ihn nur, wer die Website verwalten darf. Einmalige Abfragen gehen auch mit dem Recht zum Bearbeiten.

1. Öffne **KI-Tracking** und den Reiter **Messläufe**, dann **Zeitplan einrichten**.
2. Wähle Fragen, Anbieter und einen täglichen, wöchentlichen oder monatlichen Termin. Der Lauf startet innerhalb einer Stunde nach der gewählten Uhrzeit.
3. Wähle, wann der Zeitplan endet. Vorgeschlagen sind zwölf Monate.
4. Bestätige den Höchstbetrag je Lauf, im Monat und insgesamt bis zum Ende. Mehr Zustimmung ist nicht nötig. Es kostet nie mehr, und berechnet wird nur, was geliefert wurde.

Verlängern kannst du jederzeit. Dafür siehst du den neuen Höchstbetrag und stimmst erneut zu. Nur ein Zeitplan mit ausschließlich kostenlosen Antworten kommt ohne Ende aus.

Neue beobachtete Fragen kommen von selbst dazu, solange sie in den bestätigten Höchstbetrag passen. Die übrigen warten, bis du ihn anpasst. Ändert sich die Preisliste des Guthabens, startet kein Lauf, bis du den Zeitplan erneut bestätigst.

Jeder Lauf ist ein Eintrag in der Auftragsliste. Er zeigt je Anbieter, wie viele Antworten angekommen sind und warum andere fehlen. Eine Frage wird bis zu dreimal gestellt, wenn der Anbieter sie sicher nicht berechnet hat. Nach sechs Stunden endet der Lauf mit dem, was da ist. Fehlende Antworten kannst du danach zu einem neuen Preis nachholen.

Ist der Verkauf eines Anbieters an einem Termin gesperrt, misst der Lauf die anderen und reserviert nur für sie Geld. Sind alle gesperrt, startet kein Lauf und es wird nichts berechnet. Der Zeitplan bleibt bestehen und misst wieder alles, sobald der Verkauf offen ist, ohne neue Zustimmung.

**Abfragen planen** in der Ansicht einer Frage öffnet denselben Zeitplan. Gibt es noch keinen, ist diese Frage schon ausgewählt.

Frühere Zeitpläne für einzelne Fragen laufen weiter, bis du sie beendest oder dem gemeinsamen Zeitplan zustimmst. Neue gibt es nicht mehr.

## Unterstützte Modelle

Es antwortet das erste erlaubte Modell eines Anbieters. Claude und Perplexity antworten über OpenRouter, weil ihre eigenen Schnittstellen für Antworten mit Websuche keinen verlässlichen Höchstbetrag zulassen. Lässt sich für ein Modell kein Höchstbetrag berechnen, wird es nicht angeboten. Crawl Foundry wechselt nie von selbst zu einem anderen.

| Anbieter      | Modelle                                                                          | Websuche                            |
| ------------- | -------------------------------------------------------------------------------- | ----------------------------------- |
| OpenAI        | `gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`                                     | Eine Suche je Antwort               |
| Google Gemini | `gemini-2.5-flash-lite`                                                          | Ja                                  |
| Google Gemini | `gemini-3.8-flash`                                                               | Nein                                |
| Anthropic     | `claude-sonnet-5-5`, `claude-opus-5-5`                                           | Bis zu drei Suchen                  |
| Perplexity    | `perplexity/hydra-1-flash`                                                       | Nein                                |
| OpenRouter    | `openai/gpt-6-luna`, `openai/gpt-5.2`, `openai/gpt-5-mini`, `openai/gpt-4o-mini` | Eine Suche mit bis zu fünf Treffern |
| OpenRouter    | `anthropic/claude-haiku-5.5`, angezeigt als Claude                               | Eine Suche mit bis zu fünf Treffern |
| OpenRouter    | `perplexity/sonar`, angezeigt als Perplexity                                     | Eine Suche je Antwort               |
| Google-Suche  | AI Overview und AI Mode                                                          | Teil des Ergebnisses                |

Soll ein Modell ohne Websuche antworten, [schaltet der Betreiber sie im Profil aus](providers.md#websuche-für-ki-antworten). Auch mit eingeschalteter Suche kann ein Modell antworten, ohne zu suchen.

Der Höchstbetrag kann weit über der Schätzung liegen, weil er jede Suche und jeden internen Schritt des Modells abdeckt. Google-KI kostet auch dann Geld, wenn Google keine KI-Antwort zeigt. Schalte bei OpenRouter eigene Anbieterschlüssel, verpflichtende Plugins und kostenpflichtige Voreinstellungen aus. Der Verbindungstest sieht sie nicht.

## Wenn eine Antwort fehlt

Eine Anfrage, die nie gesendet wurde, gibt ihren Betrag frei. Ist unklar, ob eine Anfrage angekommen ist, bleibt der Höchstbetrag reserviert, in einem Lauf höchstens 24 Stunden nach dem Senden, und dieselbe Frage für diesen Anbieter, Markt und diese Sprache gesperrt. Sie wird nie doppelt gesendet. Eine späte Antwort wird noch übernommen. Bei Google-KI sucht **Beleg prüfen** nach dem ursprünglichen Auftrag.

In der [Rechnungsprüfung](invoice-check.md) gelten nur vom Anbieter gemeldete Beträge als belegt. Aus Tokens berechnete Beträge bleiben Schätzungen.

## API und lokales Modell

`POST /api/v1/workspaces/{workspace}/documents/visibility-runs` mit `action` `quote` liefert einen Preis, `explorer-quote` einen für den Prompt Explorer. Sende das Angebot zum Bestätigen unverändert zurück. Wiederhole nach einer abgebrochenen Verbindung dieselbe Bestätigung.

Betreiber können kostenlos ein Modell auf demselben Rechner verwenden. `CF_VISIBILITY_LOCAL` enthält das folgende JSON, der Server muss `POST http://127.0.0.1:PORT/v1/chat/completions` annehmen.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```
