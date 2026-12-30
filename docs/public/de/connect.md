# Mit Crawl Foundry verbinden

**Connect ist für Neukunden noch nicht öffentlich verfügbar.** Diese Anleitung gilt für freigeschaltete Installationen im Eigenbetrieb.

Mit Connect kannst du [Besuche auf deiner Website messen](#besucher-mit-connect-messen), auch wenn deine Installation nur lokal erreichbar ist. Du kannst außerdem SEO-Daten und Antworten von KI-Modellen über dein Guthaben bei Crawl Foundry kaufen. Dafür brauchst du kein eigenes Konto bei einem Datenanbieter. Connect ist freiwillig, ein [eigenes Anbieterkonto](providers.md) funktioniert weiterhin.

Nach 20 unbrauchbaren Antworten, die Crawl Foundry Geld kosten, pausieren neue Texte, Website-Auswertungen und Agentenrunden bis Mitternacht (UTC). Das gilt für alle Verbindungen desselben Zahlers zusammen. Nicht abgeholte Antworten zählen, sobald der Auftrag endet oder die Frist abläuft. Abgeholte Antworten zählen nie.

Agenten im Action Center sind über Connect noch gesperrt. Du kannst weiterhin deinen eigenen Modellzugang verwenden. Nach der Freigabe reserviert Connect den bestätigten Höchstbetrag einmal je Lauf. Du zahlst für die abgeholten Antworten zusammen. Nach einem Abbruch prüft deine Installation nur noch die Abrechnung. Antworten, die sie bis dahin nicht abgeholt hat, bleiben kostenlos. Ist ein Auftrag älter als acht Tage und die Verbindung beendet oder seit acht Tagen ohne Rückmeldung, gibt deine Installation den reservierten Betrag frei. Bereits abgerechnete Antworten bleiben bezahlt. Wenn du pausierst, beginnt keine weitere Runde. Deine Installation führt die Werkzeuge aus und sendet den Gesprächsverlauf mit den Ergebnissen an Connect.

Hast du mehrere Verbindungen, siehst du zuerst die Modelle der Verbindung, über die du Agentenläufe bezahlen kannst. Das gilt auch dann, wenn du später eine weitere Verbindung nur für die Modellansicht einrichtest.

Firmentexte und Antworten auf Bewertungen sind über Connect noch nicht verfügbar. Für beides kannst du weiterhin deinen eigenen Modellzugang nutzen.

Auch die Website-Auswertung in Wissen bleibt über Connect gesperrt. Nach der Freigabe siehst du vor jeder Bestätigung, wer zahlt, wie viel Guthaben verfügbar ist und was die Auswertung höchstens kostet. Nur geänderte Ausschnitte gehen an ein Modell ohne Speicherung. Bis zu zehn Seiten teilen sich eine Anfrage. Du zahlst nur für brauchbare Ergebnisse, die deine Installation abholt, auch wenn die Verbindung vor der Abrechnung endet. Verlierst du vor dem Abholen deine Berechtigung, bleibt diese Gruppe kostenlos und die Auswertung endet. Auch wenn das Modell für eine Gruppe keine belegbare Aussage findet, zählt die gültige Auswertung einmal. Die nächsten Gruppen folgen wie geplant. Du siehst die Kosten in deinen Ausgaben unter „Auswertung der Website“. Nur die Summe wird gerundet. Brichst du nach zwei Gruppen ab und bestätigst eine neue Auswertung, bleiben unveränderte Seiten aus diesen Gruppen kostenlos.

Sobald Connect diese Texte anbietet, zahlst du aus deinem Guthaben, wenn deine Installation einen brauchbaren Text abholt. Das gilt auch, wenn die Verbindung vor der Abrechnung endet. Unbrauchbare oder nicht abgeholte Texte bleiben kostenlos. Solange dein Firmentext entsteht, zeigt ein weiterer Klick den Stand und löst keinen neuen Kauf aus.

Löschst du eine Zusammenfassung endgültig und kaufst zum selben Website-Check eine neue, findest du den Text in einer neuen Notiz. In deinen Ausgaben siehst du jede Abbuchung einmal. Ist ein Auftrag älter als acht Tage und die Verbindung beendet oder seit acht Tagen ohne bestätigten Kontakt, schließt deine Installation den Auftrag und gibt den reservierten Betrag frei. Was Connect bereits abgebucht hat, bleibt bezahlt.

## Verbinden

**Prüfe vor dem Koppeln, wer bezahlen soll.** Das Koppeln ist kostenlos. Das monatliche Ausgabenlimit steht zunächst auf 100 € und muss beim Koppeln über 0 € liegen, auch wenn du nur messen möchtest. Eine erneute Kopplung [beendet die bisherige Connect-Messung](#käufe-anhalten-messung-beenden-oder-neu-starten) für alle Websites dieser Installation.

1. Öffne als Betreiber in deiner Installation **Einstellungen → Betreiber → Anbieter → Connect** und wähle **Mit Crawl Foundry verbinden**.
2. Melde dich bei Crawl Foundry an. Prüfe die Adresse der Installation, die zahlende Organisation und das Monatslimit. Unter **Ändern** kannst du Organisation und Betrag anpassen. Nur ein Inhaber der zahlenden Organisation kann bestätigen.
3. Prüfe nach der Rückkehr in deine Installation unter **Connect → Organisationen** die Freigaben. Bei der ersten Kopplung darf eine Organisation, deren Inhaber der Betreiber ist, sofort bis zum vollen Monatslimit kaufen. Weitere Organisationen brauchen eine eigene Freigabe.
4. Willst du nur Besuche messen, wähle bei der jeweiligen Organisation **Freigabe → Nur Messung** und speichere. Um neue Käufe für die gesamte Installation zu sperren, wähle im zahlenden Konto für diese Installation **Verbundene Installationen → Bearbeiten → Käufe anhalten**.

Prüfe auch die [Quelle für SEO-Daten und KI-Antworten](#zwischen-guthaben-und-eigenem-schlüssel-wechseln). Wenn du weder eigene Zugangsdaten hinterlegt noch eine Quelle gewählt hast, kann die Installation automatisch Connect verwenden.

Die Installation meldet sich immer selbst bei Crawl Foundry. Sie braucht dafür ausgehendes HTTPS, aber keine öffentliche Adresse und keinen offenen Port.

### Beim Installieren verbinden

Wähle bei Crawl Foundry in den Einstellungen deiner Organisation **Verbundene Installationen → Neue Installation**. Prüfe das Monatslimit von zunächst 100 € und passe es bei Bedarf unter **Ändern** an. Der Befehl enthält die Freigabe. Halte ihn vertraulich und führe ihn auf dem neuen Server aus. Der Code gilt eine Stunde und genau einmal. Prüfe anschließend die Freigaben wie in Schritt 3 und 4 unter [Verbinden](#verbinden).

## Besucher mit Connect messen

Deine Installation kann auf `localhost` bleiben. Die Browser deiner Besucher senden die Messdaten direkt an Connect. Dort werden sie am angezeigten Ort gespeichert. Connect verarbeitet die IP-Adresse und Browserdaten, um Besuche zu unterscheiden. Deine Installation ruft die Berichte über die Kopplung ab und speichert sie lokal.

Du musst die Website verwalten dürfen. Die Installation muss mit Connect gekoppelt und für die Organisation der Website freigegeben sein. **Nur Messung** genügt dafür und sperrt Käufe dieser Organisation über Connect. Bei **Messung und Käufe** gilt für Käufe das gewählte Monatslimit. Beide Optionen erfordern eine separate Bestätigung der externen Speicherung für jede Website. **Über Connect messen** erscheint nur, wenn Connect die Messung anbietet und noch keine Besucherquelle eingerichtet ist.

Unter **Andere Optionen** kannst du je nach Einrichtung dein eigenes Umami verbinden oder auf deinem Server messen. Für die lokale Messung einer öffentlichen Website müssen die Browser deiner Besucher die Installation über HTTPS erreichen können. Eine bestehende Quelle und ihr Verlauf wechseln nie automatisch zu Connect.

### Skript und Einwilligung einrichten

1. Öffne **Übersicht → Besucher → Monitoring einrichten**. Unter **Wer zählt deine Besucher?** ist **Über Connect messen** vorausgewählt.
2. Prüfe die Domain, den Speicherort und die angezeigte HTTPS-Adresse. Stimmen alle Angaben, wähle einmal **Bestätigen**. Erst dann übermittelt die Installation die Domain an Connect.
3. Wähle **Skript kopieren**. Ersetze ein bisheriges Umami-Skript und binde das neue Skript nur einmal ein. Setzt du es direkt in den `<head>`, erhält der Messserver schon beim Laden die IP-Adresse und Browserdaten. `defer` verschiebt nur die Ausführung. Soll vor der Einwilligung kein Kontakt entstehen, lass dein Banner das Skript erst nach Zustimmung laden.
4. Erkläre im Banner, was die Messung umfasst. Sie erfasst Seitenaufrufe mit Seitenpfad, soweit verfügbar die Herkunft und Browsersprache, Klickziele und Klickbereiche, Scrolltiefe sowie Leistungsdaten wie Ladezeiten und Reaktionszeiten. Die Beispiele unter **Tracking-Skript** schalten diese Messungen gemeinsam ein oder aus. Sie gelten auch für die lokale Messung.
5. Wähle **Code für Zustimmung kopieren**. Lass das Banner beide Zeilen auf jeder Seite ausführen, sobald eine gültige Einwilligung vorliegt. Das gilt auch für eine noch gültige gespeicherte Zustimmung. Die erste Zeile setzt `window.crawlFoundryConsent` für ein später startendes Skript. Die zweite sendet das Ereignis `crawl-foundry-consent` an ein bereits laufendes Skript.
6. Wähle **Code für Widerruf kopieren**. Lass das Banner bei einem Widerruf beide Zeilen in allen offenen Tabs der Website ausführen. Das Ereignis wirkt nur im jeweiligen Fenster. Prüfe die Entscheidung bei `pageshow` und beim Wechsel zurück in einen Tab erneut. Fehlt die Zustimmung oder ist sie abgelaufen, führe den Widerrufscode aus.
7. Öffne eine öffentliche Seite und stimme der Messung zu. Bei aktivem **Do Not Track** oder **Global Privacy Control** sendet der Zähler auch mit Zustimmung keine Messwerte. Warte gegebenenfalls den Countdown ab und wähle **Installation prüfen**. Zwischen zwei Abrufen liegen mindestens 30 Sekunden. **Seitenaufruf empfangen** bestätigt den Eingang. **Skript prüfen** durchsucht nur das HTML und findet ein vom Banner nachgeladenes Skript möglicherweise nicht.
8. Soll deine Installation Berichte auch bei geschlossenem Browser abrufen, wähle unter **Verbindung** die Option **Tagesabruf aktivieren**.

Am ersten Tag siehst du die aktuellen Besuche in der Liveansicht. Die Berichte zeigen nur vollständig vergangene UTC-Tage. Für die Zeit vor der Einrichtung bleiben die Werte leer.

### Übertragung und Tagesgrenze

Scheitert die Einrichtung nach der Bestätigung, wähle **Erneut versuchen**. Dabei bleibt dieselbe Quelle ausgewählt. Bei vielen Klickzielen überträgt Connect die Zahlen in mehreren Schritten. Die Standardinstallation setzt den Abruf bei geschlossenem Browser fort, solange der Server läuft. Mit **Aktualisieren** kannst du den Abruf beim letzten gespeicherten Stand fortsetzen. Es gibt keinen automatischen Wechsel zur lokalen Messung.

Für die Auswertung von Klicks und Scrolltiefe zählt Connect pro Website und UTC-Tag bis zu 50.000 verschiedene Kombinationen aus Seitenpfad, Ereignis und Ziel. Mehrere Klicks auf denselben Link derselben Seite erhöhen denselben Zähler. Ist die Grenze erreicht, steigen die vorhandenen Zähler weiter, neue Kombinationen fehlen für den Rest des Tages. Diese Lücken bleiben auch nach vollständiger Übertragung bestehen.

Deine Installation kann diese Tageswerte für den laufenden UTC-Tag und die 31 vorherigen Tage nachholen. Ältere Zähler entfernt Connect schrittweise. War deine Installation länger offline, kann der Verlauf deshalb Lücken haben. Dieses Zeitfenster gilt für die Klick- und Scrollauswertung. Die Besuchsstatistik in Umami wird getrennt gespeichert.

### Käufe anhalten, Messung beenden oder neu starten

- **Käufe anhalten** sperrt nur neue Käufe. Die Besuchermessung und der Abruf ihrer Berichte laufen weiter.
- **Monitoring ausschalten**, Archivieren und Verschieben in den Papierkorb pausieren die Messung. Die bisherigen Werte bleiben erhalten. Die Messung läuft weiter, sobald du die Website zurückholst und Monitoring wieder aktiv ist. Ist Connect vorübergehend nicht erreichbar, übermittelt deine Installation die letzte Einstellung später. Bis die Pause bei Connect ankommt, kann der Zähler weiterlaufen. Entferne das Skript, wenn die Messung sofort stoppen muss.
- **Eine Trennung oder neue Kopplung** stoppt die bisherige Connect-Messung für alle Websites dieser Installation. Endet nur die Freigabe einer Organisation, betrifft das deren Quellen. Vorhandene lokale Berichte bleiben erhalten. Eine neue Kopplung oder Freigabe aktiviert das alte Skript nicht wieder.
- **Eine Besucherquelle trennen** löscht auch ihre lokalen Auswertungen. Wähle dazu unter **Verbindung → Verwalten → Trennen** die Bestätigung **Verbindung trennen**. Andere Quellen bleiben erhalten, auch bei gleicher Domain.
- **Ein Wechsel des Kunden innerhalb derselben Organisation** löscht die Connect-Quelle samt lokalem Verlauf und löst die Löschung bei Connect aus. Sichere benötigte Auswertungen vor dem Wechsel, entferne das alte Skript und richte die Messung danach neu ein.

Entferne beim Beenden sofort das alte Skript von der Website. Ist Connect beim Trennen einer Quelle nicht erreichbar, merkt sich die Installation den Löschauftrag mit den Kennungen der Quelle und der Kopplung. Bis der Auftrag ankommt, kann das Skript weiter messen. Sobald Connect die Trennung verarbeitet, sperrt es die Erfassung und den Abruf für die betroffenen Quellen. Anschließend löscht Connect die Klick- und Scrollzahlen in mehreren Schritten und entfernt danach die Besuchsdaten aus Umami.

Willst du nach einer endgültigen Trennung wieder messen, prüfe zuerst die neue Kopplung und die Freigabe für die Organisation. Trenne dann die alte Besucherquelle, wenn du ihren lokalen Verlauf löschen möchtest. Erst danach kannst du unter **Monitoring einrichten** wieder **Über Connect messen** bestätigen. Baue das neue Skript ein und prüfe den ersten Seitenaufruf.

## Was ein Kauf kostet

Vor jedem Kauf siehst du den Höchstbetrag. Er wird in deinem Guthaben reserviert, berechnet werden nur Abfragen, die der Datenanbieter beantwortet hat. Der Rest wird wieder frei. Der Preis enthält den Aufschlag von Crawl Foundry auf den Einkaufspreis. Ohne Guthaben startet kein Kauf. Vorhandene Daten bleiben sichtbar.

Käufe über deinen eigenen Schlüssel rechnet der Anbieter weiterhin direkt mit dir ab.

Bei einem Neustart speichert Connect die Antworten auf bereits gesendete Bestellungen und schließt laufende Buchungen ab. Fehlende Belege prüft Connect nach dem Neustart erneut. Du brauchst nicht noch einmal zu bestellen.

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

Bessere Nutzungsrechte gelten auch für frühere Käufe, wenn der Verkauf pausiert. Für Texte, Website-Auswertungen und Agentenläufe erteilt Connect vor der Freigabe keine Rechte. Crawl Foundry nennt für jede Art von Daten, ob Programme, Berichte, Exporte und andere Websites sie nutzen dürfen. Deine Installation holt diese Auskunft alle paar Minuten, du musst nichts einrichten. Eine neue Erlaubnis gilt auch für Daten, die du früher gekauft hast, und kostet nichts. Endet eine Erlaubnis, bekommen Programme diese Daten nicht mehr. Menschen sehen sie weiterhin in der App.

## E-Mail über Connect

Der Versand ist noch gesperrt. Nach der Freigabe siehst du unter E-Mail die Zeile **Über Connect**, wenn der Dienst verfügbar ist. Wenn du deinen eigenen Mailserver speicherst, endet der Versand über Connect. Wartende Hinweise gehen verloren. Dein Mailserver holt sie an diesem Tag nicht nach. Für Codes, Bestätigungen, Passwortänderungen, Einladungen und den Versand von Berichten an andere Personen brauchst du ihn weiterhin.

Ohne eigenen Mailserver erhält nur die Person Hinweise, die als Inhaber der zahlenden Organisation die Verbindung freigegeben hat. Die Adresse muss bestätigt sein. Auf deiner Installation zählen nur Ereignisse der Organisation, mit der der Betreiber Connect eingerichtet hat. Du kannst Hinweise zu fertigen Berichten, Audits und Aufträgen sowie zu niedrigem Guthaben und Betreiberproblemen erhalten. Connect überträgt dafür die Nummer der Vorlage, die Sprache und eine Ereigniskennung. Den letzten Versuch kennzeichnet es zusätzlich. Der Hinweis enthält keine Angaben zur Website und keine Links aus deiner Installation.

Der Versand kostet nichts. Pro Tag nach Weltzeit gelten 50 Nachrichten je Verbindung und je zahlender Organisation über alle Verbindungen hinweg. Davon bleiben zehn für Warnungen frei. Insgesamt sind 1.000 Nachrichten pro Tag möglich. Ist eine Grenze erreicht, warten Hinweise bis zum Folgetag. Nach spätestens zwei Tagen verfallen sie. Je Lauf und Anlass erhältst du nur einen Hinweis, auch wenn du Sofort- und Sammelmails gewählt hast.

Bei einem vorübergehenden Verbindungsproblem warten die Hinweise. Lehnt der Mailserver eine Nachricht ab, unternimmt Connect insgesamt bis zu fünf Versandversuche. Bleibt die Annahme unklar, wird die Nachricht nie erneut verschickt.

**Hinweise abbestellen** gilt für dich auf allen Verbindungen. Auf der Bestätigungsseite kannst du **Hinweise wieder senden** wählen. Gibt jemand anderes die Verbindung frei, gilt dein alter Link für diese Person nicht.

Der Versanddienst entfernt den Prüfwert der Adresse und die Versandnummer nach 30 Tagen. Er behält Ereigniskennung, Vorlage, Sprache, Zustand, Zeiten und den Nachweis für die Abmeldung bis 30 Tage nach dem Trennen, damit Wiederholungen keine weitere Mail auslösen.

## Was übertragen wird

Bei der [Besuchermessung](#besucher-mit-connect-messen) enthält das öffentliche Skript eine Kennung für die Website und einen Prüfwert für die Domain. Connect leitet Seitenaufrufe und Leistungswerte mit Browserdaten und der vom Proxy übermittelten IP-Adresse an einen eigenen Umami-Dienst weiter. Umami verarbeitet Kennungen für Sitzungen und Besuche. Connect gibt dem Browser für Folgeanfragen einen Cache-Wert zurück. Die Live-Ansicht zeigt keine Besucherkennungen.

Klicks und Scrolltiefe zählt das Skript getrennt. Bei internen Links erfasst es den Seitenpfad ohne Suchparameter oder Sprungmarke, bei externen Links nur Protokoll, Host und gegebenenfalls Port. Es ordnet Klicks einem von 40 Bereichen zu und lässt Klicks in Formularen aus.

Das Skript sammelt diese Zähler kurz im geöffneten Tab und sendet sie gebündelt an Connect, etwa alle fünf Sekunden oder beim Ausblenden der Seite. Scheitert die Übertragung, sendet das Skript diese Werte nicht erneut. Ein Widerruf verwirft noch nicht gesendete Werte in diesem Tab. Bereits übermittelte Daten bleiben davon unberührt.

Beim Koppeln erhält Crawl Foundry die Adresse deiner Installation. Bei Käufen werden eine Auftragsnummer und je nach Anfrage Suchbegriffe, Domains oder Fragen an KI-Modelle sowie Land, Sprache und Gerät übermittelt. Auch Namen und andere persönliche Angaben, die du selbst in eine Anfrage schreibst, werden mitgesendet. Die Ergebnisse dieser Käufe löscht Crawl Foundry, sobald deine Installation sie abgeholt hat, sonst nach spätestens sieben Tagen. Der Beleg über den Kauf bleibt erhalten.

## Wenn etwas nicht läuft

| Anzeige                             | Was sie bedeutet und was hilft                                                                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crawl Foundry ist nicht erreichbar  | Vorhandene Daten bleiben sichtbar. Offene Aufträge laufen weiter, sobald die Verbindung steht. Nichts wird doppelt gekauft.                                                                                           |
| Wartet auf dich                     | Die Installation wurde aus einer Sicherung wiederhergestellt. Bestätige, dass die frühere nicht mehr läuft.                                                                                                           |
| Zweimal aktiv                       | Zwei Kopien derselben Installation kaufen gleichzeitig. Käufe sind angehalten. Beende die Kopie, die nicht weiterlaufen soll, und wähle in der anderen **Wieder verbinden**.                                          |
| Angehalten                          | Ein Inhaber der zahlenden Organisation hat Käufe angehalten. Er gibt sie unter **Verbundene Installationen** wieder frei.                                                                                             |
| Ein Programm bekommt `not_shared`   | Crawl Foundry hat diese Nutzung noch nicht erlaubt, oder deine Installation hat seither nicht gefragt. Aktualisiere die Installation und öffne einmal **Einstellungen** → **Betreiber** → **Anbieter** → **Connect**. |
| Ein Kauf steht auf **wird geprüft** | Der Ausgang ist noch offen. Der Betrag bleibt höchstens 24 Stunden reserviert und wird dann nach dem tatsächlichen Ergebnis abgerechnet. Bestelle bis dahin nicht erneut.                                             |

### Guthaben und Startguthaben

Unter **Team und Guthaben** steht neben **Guthaben aufladen**, wie viel du jetzt ausgeben kannst. Wenn dein Gesamtguthaben höher ist, siehst du beide Beträge. Für laufende Aufträge vorgemerktes Guthaben oder eine Tagesgrenze können den verfügbaren Betrag verringern. Die Monatsgrenze deiner Installation begrenzt nur die Ausgaben.

Wenn dir die Cloud **5 € Startguthaben anfordern** anbietet, prüfe zuerst den Namen der Organisation. Das Angebot gilt einmal pro Person für Cloud und Connect zusammen. Die ersten 5 € gelten 30 Tage. Bis zur ersten Aufladung ab 10 € kannst du davon täglich höchstens 2 € verwenden. Eine erfolgreiche Aufladung von mindestens 10 € Nettoguthaben innerhalb der angezeigten Frist bringt einmalig weitere 5 €. Dafür genügt es nicht, eine Karte zu hinterlegen.

### Warum gerade nichts gekauft wird

Hält dein Guthaben oder ein Limit Käufe an, nennt die Installation den Grund. Alles, was das Guthaben betrifft, steht auch unter **Verbundene Installationen**:

- **Kein Guthaben:** Wähle **Aufladen**. Ist im Browser ein anderes Konto angemeldet, wähle **Konto wechseln** und melde dich mit dem Cloud-Konto an, mit dem du Connect bestätigt hast. Der Aufladelink bleibt erhalten. Nach dem Bezahlen bei Crawl Foundry führt dich **Zurück zur Installation** zurück, dort klappen Käufe nach wenigen Sekunden wieder.
- **Ein Betrag ist offen:** Eine frühere Zahlung wurde zurückgeholt, nachdem ein Teil schon verbraucht war. Lade Guthaben auf, der offene Betrag wird zuerst verrechnet.
- **Guthaben gesperrt:** Eine Zahlung ist strittig oder wird geprüft. Aufladen beendet das nicht. Bereits gesendete Käufe werden noch abgerechnet.
- **Monats- oder Tageslimit verbraucht:** Erhöhe das Limit oder warte bis zum nächsten Monat oder Tag (UTC).
- **Crawl Foundry verkauft gerade keine Daten:** Dein Guthaben bleibt erhalten und du musst nichts tun. Ein bestätigter Preis gilt weiter, bis er abläuft.

Kann Crawl Foundry einen Kauf nach deiner Bestätigung nicht annehmen, endet der Auftrag sofort, die Reservierung wird frei und es wird nichts berechnet.

## Offene Verkäufe

Starte bei Verkäufen über die frühere Kopplung `check-recovery` auf der ursprünglichen Installation, die den Verkauf abgewickelt hat. Warte bei laufenden Verkäufen auf den Beleg. Bleibt ein Verkauf ungeklärt, [prüfe die Originalrechnung mit `check-invoice --grant`](invoice-check.md#verkäufe-an-verbundene-installationen-prüfen). Beide Fälle sperren die Sicherung. Bestelle nie erneut.

Passt ein verspäteter Beleg, gleiche ihn auf der verkaufenden Installation mit `reconcile-connect` ab. Verwende das Belegformat von `reconcile-cloud` mit `agreement` und `accountHash` anstelle von `order` und `accountId`. Damit erfasst du die Kosten beim Anbieter. Gelöschte Ergebnisse bleiben gelöscht und dem Käufer wird nichts berechnet.

```sh
node dist/cf.mjs reconcile-connect --home DIR --email OPERATOR --organization ID --workspace ID --grant GRANT --receipt FILE --confirm
```

Starte danach erneut `check-recovery`. Ohne passenden Beleg bleibt der Verkauf ungeklärt.

## Das frühere Connect-Profil verlassen

Installationen mit der früheren Kopplung über ein Anbieterprofil wechseln einmalig mit `node cf.mjs release-connect --home DIR`. Ohne `--confirm` ändert der Befehl nichts und nennt, was verloren geht: Es gibt keinen Weg zurück, mit dem früheren Profil gekaufte Kennzahlen werden nicht mehr angezeigt und Zeitpläne brauchen eine neue Bestätigung. Belege bleiben. Wiederhole ihn dann mit `--confirm` und verbinde unter **Einstellungen** → **Betreiber** → **Anbieter** neu.

## Trennen

Willst du nur neue Käufe verhindern, wähle **Käufe anhalten**. Eine Trennung [beendet auch die Besuchermessung über Connect](#käufe-anhalten-messung-beenden-oder-neu-starten) für alle Websites dieser Installation. Entferne die Skripte von den betroffenen Websites.

Beide Seiten können jederzeit trennen, in der Installation unter **Einstellungen → Betreiber → Anbieter → Connect** und bei Crawl Foundry unter **Verbundene Installationen**. Laufende Käufe werden noch abgerechnet. Dein Guthaben bleibt bei Crawl Foundry.

Verbindest du dieselbe Installation später wieder mit derselben Organisation, bleiben die bisherigen Kaufbelege erhalten. Die Besuchermessung musst du [neu einrichten](#besucher-mit-connect-messen).
