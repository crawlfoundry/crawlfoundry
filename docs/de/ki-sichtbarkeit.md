# KI-Sichtbarkeit und Prompt Explorer

[English](../visibility.md) · [Lokale Entwicklung](README.md)

Prompts, manuell erfasste Antworten und die Auswertung funktionieren ohne konfigurierte Anbieter. Externe Modellabfragen bleiben deaktiviert, bis der Betreiber Anbieterzugänge oder ein kostenloses lokales Modell einrichtet.

## Unterstützte Anbieter und Standardmodelle

Jeder Anbieter nutzt einen eigenen Adapter mit standardmäßig aktivierter Websuche bzw. Grounding, damit die Antworten den regulären Verbraucherprodukten entsprechen. Die Modellkennungen sind zentral in `packages/core/src/providers/visibility-models.ts` gepflegt und per Konfiguration anpassbar.

| Anbieter             | Verbraucher-Standardmodell (API)                                                | Websuche / Grounding                                          | Preisbasis (USD)                                                                          |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| OpenAI (ChatGPT)     | `gpt-6-luna` (`gpt-6.2-sol` konfigurierbar)                                     | Responses API `web_search` + `web_search_call.action.sources` | 0,01 $ / Suche + Tokens (0,10 $ / 0,50 $ je 1 Mio.)                                       |
| Google Gemini        | `gemini-3.8-flash`                                                              | `google_search` Grounding + `groundingMetadata`               | 0,014 $ / Suchabfrage + Tokens (0,75 $ / 3,75 $ je 1 Mio. Promo; ab 2027 1,50 $ / 7,50 $) |
| Perplexity           | `perplexity/sonar` (Agent API `/v1/agent`)                                      | Eingebaute `web_search` + `search_results`                    | 0,001–0,0025 $ / Suche + Tokens (0,25 $ / 2,50 $ je 1 Mio.)                               |
| Anthropic (Claude)   | `claude-sonnet-5-5`                                                             | Messages API `web_search_20250305` + `citations`              | 0,01 $ / Suche + Tokens (2,00 $ / 10,00 $ je 1 Mio.)                                      |
| Google AI Overviews  | DataForSEO `serp/google/organic/live/advanced` (`load_async_ai_overview: true`) | Google-Suche Live-SERP-Referenzen                             | 0,004 $ Live (0,0012 $ Standard-Queue)                                                    |
| Google AI Mode       | DataForSEO `serp/google/ai_mode/live/advanced`                                  | Google-Suche AI-Mode-Referenzen                               | 0,004 $ Live (0,0012 $ Standard-Queue)                                                    |
| Lokal (Eigenbetrieb) | Konfiguriert (z. B. `local-qa:1`)                                               | Aus, sofern nicht vom lokalen Dienst geliefert                | 0,00 € (kostenlose Option)                                                                |

Für die lokale Entwicklung mit einem kostenlosen Loopback-Modell hinterlegst du weiterhin `visibility.json` neben `postgres` (bzw. `CF_VISIBILITY_LOCAL`):

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```

## Prompt Explorer, Zustimmung und Abrechnung

1. Gib unter **KI-Sichtbarkeit → Prompt Explorer** Frage, Marke, Markt und Sprache ein und wähle die gewünschten Anbieter.
2. Über **Preis prüfen** siehst du vor jeder Buchung die geschätzten Anbieterkosten in USD, den Umrechnungskurs, den verbindlichen EUR-Höchstbetrag, dein verfügbares Guthaben und ein eventuelles Tageslimit.
3. Erst deine Bestätigung reserviert den Höchstbetrag im Guthaben und den Budgetzählern und startet die Abfragen. Nach Abschluss werden nur die tatsächlich angefallenen Kosten abgerechnet; ein Restbetrag wird sofort freigegeben. Bei unklarem Netzwerk- oder Zeitablauf nach dem Versand (`Ausgang unklar`) wird niemals automatisch ein Doppelkauf ausgelöst; DataForSEO-Abrufe lassen sich lesend per **Beleg prüfen** abgleichen.
4. Über **Als Prompt ins Tracking speichern** übernimmst du Frage, Antworten, Zitate und Marken ohne erneute Abfrage in den Tracker.
5. An einzelnen Prompts stehen weiterhin **Modell abfragen** und **Abfragen planen** (1 bis 30 Läufe, täglich oder wöchentlich) je Anbieter bereit.

## Grenzen und Schnittstelle

- Höchstens **200 Prompts im Tracking je Website** und **3.000 Antworten je Lauf** (entsprechend den Vorgaben des Altprodukts), bei Kostenkontrolle über verbindlichen Höchstbetrag, Guthaben und Organisationslimits.
- Zitate werden als bereinigte öffentliche HTTP/HTTPS-URLs ohne Query-Parameter oder Fragmente gespeichert; weitere abgerufene URLs bleiben unter weiteren Quellen getrennt.
- Das optionale kostenlose Loopback-Modell bleibt unter `POST http://127.0.0.1:<port>/v1/chat/completions` (`max_tokens: 512`, `finish_reason: "stop"`) verfügbar.
