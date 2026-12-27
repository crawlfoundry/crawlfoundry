# Mit Crawl Foundry verbinden

Eine selbst gehostete Installation kann SEO-Daten und Antworten von KI-Modellen über dein Guthaben bei Crawl Foundry kaufen. Du brauchst dann kein eigenes Konto bei einem Datenanbieter. Einmal verbunden, läuft es ohne Ablaufdatum weiter. Connect ist freiwillig, ein [eigenes Anbieterkonto](providers.md) funktioniert weiterhin.

Solange Crawl Foundry den Dienst noch nicht freigeschaltet hat, zeigt **Einstellungen** → **Betreiber** → **Anbieter** keinen Eintrag **Connect**.

## Verbinden

1. Öffne in deiner Installation **Einstellungen** → **Betreiber** → **Anbieter** → **Connect** und wähle **Mit Crawl Foundry verbinden**.
2. Der Browser öffnet Crawl Foundry. Melde dich dort an, wähle die Organisation, die bezahlt, und lege fest, wie viel die Installation im Monat höchstens ausgeben darf. Bestätigen kann nur ein Inhaber dieser Organisation.
3. Du landest wieder in deiner Installation. Hast du noch keinen eigenen Zugang für SEO-Daten oder KI-Antworten hinterlegt, nutzt sie dafür ab jetzt dein Guthaben.

Die Installation meldet sich immer selbst bei Crawl Foundry. Sie braucht dafür ausgehendes HTTPS, aber keine öffentliche Adresse und keinen offenen Port.

### Beim Installieren verbinden

Wähle bei Crawl Foundry in den Einstellungen deiner Organisation **Verbundene Installationen** → **Neue Installation**. Du bekommst einen fertigen Befehl mit einem Code. Führe ihn auf dem neuen Server aus, danach ist die Installation schon verbunden. Der Code gilt eine Stunde und genau einmal.

## Was ein Kauf kostet

Vor jedem Kauf siehst du den Höchstbetrag. Er wird in deinem Guthaben reserviert, berechnet wird nur, was geliefert wurde. Der Preis enthält den Aufschlag von Crawl Foundry auf den Einkaufspreis. Ohne Guthaben startet kein Kauf. Vorhandene Daten bleiben sichtbar.

Käufe über deinen eigenen Schlüssel rechnet der Anbieter weiterhin direkt mit dir ab.

## Limits

| Limit                            | Wer es setzt                        | Wofür es gilt                                    |
| -------------------------------- | ----------------------------------- | ------------------------------------------------ |
| Monats- und Tageslimit           | Inhaber der zahlenden Organisation  | Alles, was diese Installation kauft              |
| Monatslimit der Installation     | Betreiber der Installation          | Kann das Limit des Zahlers senken, nicht erhöhen |
| Limit je Organisation            | Betreiber der Installation          | Eine Organisation in dieser Installation         |
| [Limit je Mitglied](spending.md) | Inhaber und Admins der Organisation | Eine Person                                      |

Es gilt immer das engste Limit. Eine Organisation ohne eigenes Limit kann nicht kaufen, bis der Betreiber es ihr erlaubt.

## Zwischen Guthaben und eigenem Schlüssel wechseln

Unter **Einstellungen** → **Betreiber** → **Anbieter** steht, woher die SEO-Daten kommen. Mit **Quelle ändern** wechselst du jederzeit, ohne neu zu installieren. Laufende Käufe enden bei der Quelle, bei der sie begonnen haben. Prüfe danach deine Zeitpläne für lokale Rankings und bestätige den neuen Preis.

KI-Antworten haben eine eigene Zeile und eine eigene Quelle:

- **Google** (AI Overviews und AI Mode) folgt der Quelle für SEO-Daten.
- **GPT, Claude und Perplexity** folgen der Quelle für KI-Antworten. Kommen sie aus dem Guthaben, ruhen die eigenen Schlüssel für Anthropic und Perplexity.
- **Eigene Schlüssel für OpenAI und Gemini** nutzt die Installation weiterhin direkt.

Ein [Messlauf der KI-Sichtbarkeit](visibility.md) kostet nie mehr als den bestätigten Höchstbetrag, auch wenn er beide Quellen nutzt. Agenten und Texte nutzen weiterhin deine eigenen Schlüssel.

## Programme, Berichte und Exporte

[Programme, die über API oder MCP verbunden sind](mcp.md), nutzen Daten aus Connect wie Daten aus einem eigenen Konto. Sie sehen den Preis, kaufen innerhalb ihres Budgets und lesen das Gekaufte. Das Budget, die Limits dieser Installation und das Limit des Zahlers gelten zusammen.

Crawl Foundry nennt für jede Art von Daten, ob Programme, Berichte, Exporte und andere Websites sie nutzen dürfen. Deine Installation holt diese Auskunft alle paar Minuten, du musst nichts einrichten. Eine neue Erlaubnis gilt auch für Daten, die du früher gekauft hast, und kostet nichts. Endet eine Erlaubnis, bekommen Programme diese Daten nicht mehr. Menschen sehen sie weiterhin in der App.

## Was übertragen wird

Crawl Foundry erhält die Adresse deiner Installation, die gesuchten Begriffe, Domains oder Fragen an KI-Modelle mit Land, Sprache und Gerät und eine Auftragsnummer. Namen von Nutzern, Kunden und Websites werden nicht mitgeschickt. Ergebnisse löscht Crawl Foundry, sobald deine Installation sie abgeholt hat, sonst nach spätestens sieben Tagen. Der Beleg über den Kauf bleibt erhalten.

## Wenn etwas nicht läuft

| Anzeige                             | Was sie bedeutet und was hilft                                                                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crawl Foundry ist nicht erreichbar  | Vorhandene Daten bleiben sichtbar. Offene Aufträge laufen weiter, sobald die Verbindung steht. Nichts wird doppelt gekauft.                                                                                           |
| Wartet auf dich                     | Die Installation wurde aus einer Sicherung wiederhergestellt. Bestätige, dass die frühere nicht mehr läuft.                                                                                                           |
| Zweimal aktiv                       | Zwei Kopien derselben Installation kaufen gleichzeitig. Käufe sind angehalten. Beende die Kopie, die nicht weiterlaufen soll, und wähle in der anderen **Wieder verbinden**.                                          |
| Angehalten                          | Ein Inhaber der zahlenden Organisation hat Käufe angehalten. Er gibt sie unter **Verbundene Installationen** wieder frei.                                                                                             |
| Ein Programm bekommt `not_shared`   | Crawl Foundry hat diese Nutzung noch nicht erlaubt, oder deine Installation hat seither nicht gefragt. Aktualisiere die Installation und öffne einmal **Einstellungen** → **Betreiber** → **Anbieter** → **Connect**. |
| Ein Kauf steht auf **wird geprüft** | Der Ausgang ist noch offen. Der Betrag bleibt höchstens 24 Stunden reserviert und wird dann nach dem tatsächlichen Ergebnis abgerechnet. Bestelle bis dahin nicht erneut.                                             |

### Warum gerade nichts gekauft wird

Hält dein Guthaben oder ein Limit Käufe an, nennt die Installation den Grund. Alles, was das Guthaben betrifft, steht auch unter **Verbundene Installationen**:

- **Kein Guthaben:** Lade Guthaben auf. Nach dem Bezahlen bei Crawl Foundry führt dich **Zurück zur Installation** zurück, dort klappen Käufe nach wenigen Sekunden wieder.
- **Ein Betrag ist offen:** Eine frühere Zahlung wurde zurückgeholt, nachdem ein Teil schon verbraucht war. Lade Guthaben auf, der offene Betrag wird zuerst verrechnet.
- **Guthaben gesperrt:** Eine Zahlung ist strittig oder wird geprüft. Aufladen beendet das nicht. Bereits gesendete Käufe werden noch abgerechnet.
- **Monats- oder Tageslimit verbraucht:** Erhöhe das Limit oder warte bis zum nächsten Monat oder Tag (UTC).
- **Crawl Foundry verkauft gerade keine Daten:** Dein Guthaben bleibt erhalten und du musst nichts tun. Ein bestätigter Preis gilt weiter, bis er abläuft.

Kann Crawl Foundry einen Kauf nach deiner Bestätigung nicht annehmen, endet der Auftrag sofort, die Reservierung wird frei und es wird nichts berechnet.

## Das frühere Connect-Profil verlassen

Installationen mit der früheren Kopplung über ein Anbieterprofil wechseln einmalig mit `node cf.mjs release-connect --home DIR`. Ohne `--confirm` ändert der Befehl nichts und nennt, was verloren geht: Es gibt keinen Weg zurück, mit dem früheren Profil gekaufte Kennzahlen werden nicht mehr angezeigt und Zeitpläne brauchen eine neue Bestätigung. Belege bleiben. Wiederhole ihn dann mit `--confirm` und verbinde unter **Einstellungen** → **Betreiber** → **Anbieter** neu.

## Trennen

Beide Seiten können jederzeit trennen, in der Installation unter **Einstellungen** → **Betreiber** → **Anbieter** → **Connect** und bei Crawl Foundry unter **Verbundene Installationen**. Neue Käufe enden sofort, laufende werden noch abgerechnet. Dein Guthaben bleibt bei Crawl Foundry.

Verbindest du dieselbe Installation später wieder mit derselben Organisation, läuft die alte Verbindung mit ihren Belegen weiter.
