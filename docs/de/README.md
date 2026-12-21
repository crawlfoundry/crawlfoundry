# Crawl Foundry

[English](../../README.md) · [Mitwirken](mitwirken.md) · [Architektur](../adr/0001-audit.md#deutsch)

Crawl Foundry prüft statisches HTML und hält den ursprünglichen Befund im Arbeitspaket fest. Nach deiner Korrektur zeigt die Nachprüfung, was sich geändert hat. Dieselben Belege sind in der Anwendung, über REST und über lesendes MCP verfügbar. PostgreSQL, pg-boss und ein eigener Worker verarbeiten die Aufträge.

## Eigener Server mit Docker

Die [Installationsanleitung](betrieb.md) führt dich durch die Einrichtung. Für Audits reicht die Grundinstallation. Danach kannst du [interne Besucherstatistiken mit Umami](../../deploy/templates/tracking.md#interne-besucheranalyse) und [Keyword-Vorschläge](autocomplete.md) unabhängig voneinander aktivieren. Beide benötigen jeweils einen weiteren Container. Wer eine bestehende Umami-Instanz anbindet, braucht dafür keinen zusätzlichen Container. Bei direkten Webvorschlägen gehen Suchbegriff, Land und Sprache nach deiner Bestätigung an Google.

## Eigene Website prüfen

Verwende Node.js 24.15.0 mit Corepack und pnpm 10.19.0 unter Windows oder Linux auf x64. Für den dauerhaften lokalen Entwicklungsbetrieb starte die Anwendung als normaler Benutzer.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev:local
```

Öffne [Crawl Foundry](http://127.0.0.1:3101). Das Terminal zeigt den privaten Pfad zum Einmalcode. Gib ihn ein, benenne deine Organisation, lege das Inhaberkonto an und wähle deine Website oder das Beispiel. Ohne Bestätigung läuft keine Prüfung. Die Daten bleiben unter `CrawlFoundry/developer` im lokalen Anwendungsdatenverzeichnis. Schütze den Ordner. Strg+C oder `corepack pnpm dev:stop` beendet den Betrieb. Nach Schemaänderungen aktualisiert `corepack pnpm dev:update` die gestoppte Installation. Der Befehl prüft offene Arbeit und erstellt im selben Datenbankverzeichnis eine Kopie, die keine Verbindungen annimmt. Eine nach einem Abbruch noch laufende lokale Datenbank wird erst nach Prüfung von Identität und Leerlauf verwendet. Bei einer Unterbrechung denselben Updatebefehl erneut ausführen. Er setzt die Aktualisierung nur mit passender Kopie und Installation fort. Die Kopie liegt auf demselben Gerät und wird nie automatisch zurückgespielt. Bewahre wichtige Sicherungen zusätzlich auf einem anderen Gerät auf.

1. Wähle im Dashboard **Website hinzufügen**. Gib die Domain ohne Pfad an. Öffne **Website prüfen** und kontrolliere Organisation und Seitenlimit.
2. Wähle eine HTML-Startseite in UTF-8 oder einen Ordner mit `index.html`. Verwende nur öffentliche Seiten. Die Grenzen liegen bei 25 Dateien, 512 KiB je Seite und 4 MiB einschließlich der Anfragedaten. Prüfe die Pfade und bestätige. Skripte bleiben inaktiv. Die Auftrags- und Audittabellen enthalten kein Roh-HTML.
3. Filtere die Befunde und öffne die betroffene Seite. Wähle **Arbeitspaket anlegen**. Korrigiere die Seite bei dir und bestätige die Umsetzung. Starte die Nachprüfung mit den geänderten Dateien. Der Vorher-Beleg bleibt auch dann am Paket, wenn die Laufdetails bereits abgelaufen sind.
4. Unter **Einstellungen** findest du Website-Vorgaben, Lesezugriffe und die Betreiberdiagnose. Der Dateiimport misst nur die exportierten Inhalte. Eine fehlende Zielseite schränkt die Abdeckung ein. Der HTTP-Status bleibt unbekannt. Das [Betriebshandbuch](betrieb.md) erklärt den isolierten HTTP-Abruf, Zugänge, Sicherung und Wiederherstellung.

### Persönliche Einstellungen

Unter **Konto** wählst du Sprache und Erscheinungsbild für diesen Browser. Als angemeldetes Mitglied kannst du beides auch als Vorgabe für deine weiteren Sitzungen speichern. Am selben Gerät behält jedes Konto seine eigenen Einstellungen. Wenn du die Kontovorgabe entfernst, bleibt die Auswahl im Browser erhalten. Speichern zwei Sitzungen gleichzeitig unterschiedliche Vorgaben, lade zuerst die aktuelle Auswahl neu.

### Ausgewählte Pfade prüfen

Aktiviere für einen lokalen Exportordner **Pfade vor dem Einlesen auswählen**. Überschreitet der Ordner das Seitenlimit, öffnet sich die Auswahl automatisch. Trenne Pfade mit Kommas. Ein Stern am Ende schließt alle Pfade mit diesem Anfang ein, beispielsweise `/shop/*`. Ausschlüsse haben Vorrang. Die Startseite bleibt ausgewählt. Wähle bei Bedarf einzelne Seiten ab und klicke auf **Auswahl prüfen**. Änderungen am Filter wählen alle Treffer erneut aus.

In diesem Modus liest die Anwendung nur die ausgewählten Dateien. Eine Teilmenge führt zu einem unvollständigen Lauf, auch wenn sie alle verlinkten Ziele enthält. Fehlende Dateien belegen keinen defekten Link. Verwende für die Nachprüfung dieselbe Auswahl und dasselbe Limit. Pro Lauf sind höchstens 25 Seiten, 512 KiB je Seite und 4 MiB einschließlich der Anfragedaten möglich.

Unter **Crawls** vergleichst du Prüfläufe. Für lokale HTML-Exporte bleiben neben den drei jüngsten vollständigen Läufen die zwei jüngsten Teilläufe verfügbar. Die Ansicht zeigt die nur einmal geprüften Pfade. Bei geänderter Auswahl gilt eine Behebung als unbelegt. Zu jedem gespeicherten Befund aus einem Teillauf gehört ein interner Prüfwert für die tatsächlich geprüften Pfade. Er verfällt mit dem Beleg. Ist der Umfang eines alten Belegs unbekannt, beginne mit einem neuen Befund.

### Einen Befund bearbeiten

Im **Site Audit** entspricht der Prozentwert dem Anteil der geprüften URLs ohne Fehler. Auch bei 100 % kann es Warnungen geben. Öffne die zuerst empfohlene Prüfregel für die Begründung und die betroffenen URLs. Für eine CSV oder eine lokale Anleitung kannst du einzelne Zeilen der aktuellen Tabellenseite auswählen. Suchklicks erscheinen nur für eindeutig zugeordnete URLs aus einem verbundenen Bericht mit eigener Zeitangabe.

Unter **Links** siehst du wiederkehrende Platzierungen, die Zahl der Quellseiten im gesamten Crawl sowie Verweisziele mit noindex oder abweichendem Canonical. Ausgeblendete Linktexte bleiben von fehlenden unterscheidbar. Ein HTML-Export belegt weder HTTP-Antworten noch Weiterleitungen. Regelversion 3 erkennt fehlerhaftes JSON-LD, ohne die Inhalte der Blöcke zu speichern. Ein übersprungener Block gilt bei der Nachprüfung als ungeprüft. Unveränderte Regeln aus Version 2 bleiben vergleichbar. Lege für alte Robots-Befunde einen neuen Vorher-Beleg an, da die frühere Prüfung eine Vorschauoption als Sperre werten konnte.

Die URL-Ansicht bewahrt den gewählten Crawl und die Filter der Seitenliste in der Adresse. Befunde, Inhalt, Links, Leistung, strukturierte Daten und Verlauf haben eigene Reiter. Unter **Leistung** kannst du für den neuesten Crawl Messwerte aus dem verbundenen Tracking oder Umami abrufen. Dafür brauchst du das Recht zur Aktualisierung und genau diesen Pfad im gespeicherten Bericht. Fehlt der Pfad, bleibt der Seitenwert offen. Auf der Übersicht öffnet **Prüfnachweise und Aufgaben** die einzelnen Belege.

**Strukturierte Daten** prüft ausgewählte Felder für sechs Formate anhand der jeweiligen Referenz für [Product](https://developers.google.com/search/docs/appearance/structured-data/product-snippet), [BreadcrumbList](https://developers.google.com/search/docs/appearance/structured-data/breadcrumb), [Event](https://developers.google.com/search/docs/appearance/structured-data/event), [Recipe](https://developers.google.com/search/docs/appearance/structured-data/recipe), [LocalBusiness](https://developers.google.com/search/docs/appearance/structured-data/local-business), [VideoObject](https://developers.google.com/search/docs/appearance/structured-data/video). Wähle **Feldhinweise** und öffne eine URL. Du siehst das betroffene Feld, die Anzahl und einen Korrekturvorschlag. Die lokale Prüfung in Version 1 erkennt ausdrücklich deklarierte Schema.org-Kontexte im JSON-LD und führt lokale Kennungen zusammen. Preis und Währung müssen zum selben Angebot gehören. Bei mehrdeutigen Verweisen, widersprüchlichen Angaben oder unlesbaren Blöcken bleiben Datensätze ungeprüft. Gespeichert werden ausschließlich vordefinierte Feldnamen und Zähler. Die Hinweise haben keinen Einfluss auf die Fehlerquote oder auf Nachprüfungen. Sie belegen keine Freigabe für erweiterte Suchergebnisse. Bei älteren Läufen ohne diesen Nachweis bleibt der Wert offen.

### Aktivitäten prüfen und Kundenbericht erstellen

Unter **Organisation → Guthaben** kannst du [ein Tageslimit festlegen oder einen Monat je Kunde auswerten](kundenabrechnung.md).

Inhaber und Administratoren können unter **Organisation → Aktivität** nach Website, Ereignistyp oder Suchbegriff filtern. Öffne eine Prüfung, ein Arbeitspaket oder einen bestätigten Keyword-Auftrag für die zugehörigen Details. Die CSV enthält die geladenen Seiten nach erneuter Rechteprüfung. Die Liste zeigt für jeden Schritt das eigene Datum, auch für die Entscheidung zum Arbeitspaket.

Unter **Berichte** kannst du Entwürfe und fertige Berichte filtern. Wer einen neuen Bericht erstellt hat und wer das Team verwaltet, sieht den aktuellen Anzeigenamen, solange die ursprüngliche Mitgliedschaft noch Zugriff auf die Website erlaubt. Andere Leser sehen das Datum. Ein Wiedereintritt begründet eine neue Mitgliedschaft. Wer die Website verwaltet, sieht auch, ob die aktuelle Fassung freigegeben ist.

Öffne **Messstand prüfen** und wähle den Zeitraum in der Kopfzeile. Jede Quelle endet am letzten erfassten Tag. Prüfe vor dem Erstellen die Datumsgrenzen, Lücken und die Uhrzeit des letzten Messwerts. Bei neuem Tracking muss der erste Seitenaufruf bereits im Abruf enthalten sein. Ein Zeitraumwechsel liest nur gespeicherte Daten. Fehlende Messungen kannst du bei der jeweiligen Quelle mit **Verlauf abrufen** nachladen, auch beim Erstellen eines Berichts. Gespeicherte Entwürfe, fertige Berichte und Kundenfassungen behalten ihre Werte und Zeiträume.

Prüfe vor einem Kundenwechsel unter **Kunden** oder in den Website-Einstellungen, welche aktiven Teammitglieder Zugriff erhalten, behalten oder verlieren. Mögliche Empfänger künftiger Berichte stehen gesondert dabei. Bei älteren Zuordnungen ohne Kundennamen kann der bisherige Zugriff unklar sein. Mit dem Wechsel verfallen Leseschlüssel und Berichtsfreigaben. Tägliche Abrufe werden deaktiviert und gespeicherte Google-URL-Prüfungen gelöscht.

**Erledigte Arbeiten** ist ein optionaler Abschnitt. Er zählt Umsetzungsbestätigungen und pro Arbeitspaket die letzte vergleichbare Nachprüfung nach UTC-Datum. Ergebnisse aus lokalen HTML-Exporten, Prüfungen im isolierten Netzwerk und der Google-Suche erscheinen getrennt. Fehlende, abgelaufene und simulierte Belege bleiben außen vor. Beim Erstellen kannst du die einzelnen Arbeitspakete im Action Center öffnen. Der Bericht übernimmt für diesen Abschnitt Zahlen und Text ohne Pfade, Suchanfragen oder Namen. Prüfe jede Fassung vor der Freigabe für Kunden.

## Daten im lokalen Betrieb verbinden

Richte unter **Besucher** das Crawl Foundry Tracking ein oder verbinde dein eigenes Umami, Google Analytics, Matomo, Plausible oder Cloudflare Web Analytics. Ohne Verbindung können gekennzeichnete Beispiele erscheinen. Nach der Einrichtung siehst du nur Messungen der verbundenen Website. Beim Prüfen einer einzelnen Seite bleiben die Gesamtwerte im Website-Bericht erhalten.

Unter **Organisation → Einstellungen → Verbindungen** verwaltest du Google-Konten und siehst für jede zugewiesene Website den letzten erfolgreichen Abruf, den Eingang des ersten Seitenaufrufs und offene Einrichtungsschritte. **Stand neu laden** liest lokal gespeicherte Werte. Öffne über die Domain die Website-Einstellungen oder über einen Dienst die Auswertung. Die Google-Property wählst du pro Website. Nach einem Kontowechsel bleiben ältere Werte bis zum nächsten erfolgreichen Abruf gekennzeichnet.

Mit **Messwerte abrufen** wählst du im Standardzeitraum des Dashboards oder unter **Verbindungen** bis zu 20 Verbindungen der angezeigten Websites. Jeder Abruf läuft einzeln. Beim Anhalten entfallen die übrigen Abrufe. Schlägt ein Abruf fehl, bleibt der letzte erfolgreiche Stand erhalten. Solange der jeweilige Reiter sichtbar ist und du die nötigen Rechte hast, prüft **Besucher** alle fünf Minuten und **Google-Suche** stündlich, ob ein neuer Abruf fällig ist. Nach dem Schließen des Reiters enden diese Browserabrufe.

Für regelmäßige Messungen bei geschlossenem Browser öffnest du nach dem ersten erfolgreichen Bericht **Tagesabruf**. Prüfe die Verbindung und wähle **Tagesabruf aktivieren**. Die Funktion ist anfangs ausgeschaltet. Besucher ist täglich um 00:30 UTC fällig, die Google-Suche um 09:20 UTC. Im Dialog siehst du den nächsten Termin in deiner Zeitzone. Lass Server, Hintergrunddienst und gegebenenfalls das lokale Tracking laufen. Ausgefallene Tage werden zu einem aktuellen Abruf zusammengefasst. Bricht ein laufender Abruf ab, folgt der nächste automatische Versuch am Folgetag. Ein manueller Abruf bleibt möglich. Unter **Tagesabruf anhalten** beendest du die Freigabe. Nach Rechteentzug, Trennung, Kontowechsel oder Wiederherstellung ist eine neue Freigabe nötig.

Bei verbundener Search Console findest du den **Google-Index** im **Site Audit** und unter **Google-Suche**. Unter **Seiten** und bei den ausgewählten URLs eines Befunds öffnet **URLs für Google-Index wählen** den gespeicherten Status der aktuellen Auswahl. Auch in der Detailansicht einer geprüften URL siehst du die lokal gespeicherten Werte. **In Google-Index öffnen** übernimmt die Adresse ins Formular. Erst **Indexstatus abrufen** fragt Google nach bis zu drei öffentlichen URLs deiner Website und Property. Adressen mit Parametern, Sprungmarken oder privaten Pfaden sind ausgeschlossen.

Mit **Im Prüfverlauf dieser Website speichern** behältst du die letzten beiden Prüfungen für bis zu 200 URLs. Die Option ist anfangs ausgeschaltet. Gespeichert werden der Beginn des Abrufs, Statuscodes, der letzte Crawl und zur Website und Property passende kanonische URLs. Filtere nach Adresse, Status oder Änderungen, vergleiche zwei Prüfungen und exportiere die gefilterten Zeilen. Bei einem Fehler für eine einzelne URL bleibt der vorige Befund sichtbar. Scheitert ein Sammelabruf, bleibt der gesamte Verlauf unverändert. Nach dem Trennen, einem Wechsel der Property oder einer Wiederherstellung ist der Verlauf leer. Einzelprüfungen zeigen nur die ausgewählten URLs.

Wähle im **Dashboard**, in der **Organisation** oder im Verlauf unter **Besucher** oder **Google-Suche** einen Zeitraum. Beim Öffnen siehst du die gespeicherten Werte. Wer die Website verwaltet, kann fehlende Verläufe für bis zu 480 Tage ausdrücklich abrufen. Im Dashboard gilt der Abruf für die angezeigte Auswahl. Die Daten bleiben der jeweiligen Website, Verbindung und Zeitspanne zugeordnet. Eine neuere Messung der Quelle kennzeichnet einen früheren Abruf als veraltet. Je nach Anbieter ist die verfügbare Historie kürzer oder es fehlt eine Vergleichsperiode.

Öffne unter **Google-Suche** eine Suchanfrage, eine Zielseite oder eine gemessene Kombination für den Einzelverlauf. Der Server prüft die Zeile im gespeicherten Bericht und filtert auf die genaue Website. Der Zeitraum am Diagramm verändert die separat datierten Listen, Felddaten und Ereignisse nicht. Ein Verbindungswechsel, die Entfernung der Quelle oder eine Wiederherstellung macht diese zusätzlichen Abrufe ungültig.

Für lokales Tracking brauchst du ein vertrauenswürdiges Umami-Verzeichnis der Version 3.5.1 mit installierten Abhängigkeiten, gebauter Standalone-Anwendung und statischen Dateien. Starte zuerst das Tracking in einem eigenen Terminal und danach die Website-Anwendung. Das Tracking hat eine eigene lokale Datenbank und private Zugangsdaten unter `CrawlFoundry/developer/monitoring`. Strg+C oder `corepack pnpm dev:tracking --stop` beendet es.

```sh
corepack pnpm dev:tracking /pfad/zu/umami
corepack pnpm dev:local
```

Für eingekaufte SEO-Daten verwenden wir [DataForSEO](../market-supplier.md#deutsch) mit einem an den Workspace gebundenen Konto und Preisvorschau. Echte Käufe sind bis zur Einrichtung deaktiviert. Das Konto speicherst du unter Einstellungen → Instanz → Anbieter. Die Demo nutzt es nie.

Die optionalen Konfigurationsdateien gehören in das private Verzeichnis `CrawlFoundry/developer`. Halte die Dateien aus dem Repository heraus. Starte die Anwendung nach Änderungen neu.

- `google.json` enthält `clientId`, `clientSecret` des OAuth-Webclients und `testing` als Wahrheitswert. Die lokale Rücksprungadresse lautet `http://127.0.0.1:3101/api/v1/google/callback`. Verbinde das Konto in den Organisationseinstellungen und wähle für die Website die passende Property. Search Console und Analytics verwenden getrennte Berechtigungen.
- [Domain-Übersicht](domain-uebersicht.md), [freigegebene Marktdaten](marktkatalog.md) und [Backlinks](backlinks.md) zeigen Herkunft, Vergleichsstände und Einzelbelege. Das [Domain-Profil](domain-profil.md) führt jeden Abruf einer Domain je Kunde zusammen.
- [Website übertragen](../site-transfer.md) beschreibt den Zugriff auf ausdrücklich übernommene HTML-Prüfungen.
- [Startguthaben im Test](welcome-gifts.md) dokumentiert die inaktive Testregel.
- [Marktdaten importieren](marktimport.md) erklärt den Domain- und Linkvergleich ohne Einkauf.
- [Marktbelege über REST oder MCP lesen](marktbelege.md) erklärt die Freigabe für einen ausgewählten Arbeitsbereich.
- [Tageswerte und Prüfzahlen lesen](messwerte-lesen.md) beschreibt die getrennten Berechtigungen für REST und MCP.
- [Arbeitspläne prüfen](agent-plans.md) und [laufende Prüfungen abbrechen](pruefung-abbrechen.md).
- Als Betreiber [ungeklärte Agentenkosten abgleichen](agent-reconciliation.md).
- [Positionsänderungen und Suchnachfrage](rank-trends.md) sowie [Merkmale der Suchergebnisse](rank-features.md) auswerten.
- [So berechnet der Server Ranking-Übersichten, Tabellen und Wettbewerber](rankings-lesemodell.md).
- [Ein Wettbewerber-Pool je Website für Rankings, Wettbewerbsanalyse und Keyword-Recherche](wettbewerber-pool.md).
- [Eine Definition des Zeitraums für jede Seite und Quelle: sechs Stufen in festen Tagen](zeitraeume.md).
- [Testguthaben aufladen](aufladung.md) und eine Erstattung in der lokalen Demo prüfen.
- [Ranking-Zeitpläne](ranking-zeitplaene.md) erklärt Einzelprüfungen, automatische Termine, Enddaten und Obergrenzen.
- [Gebietsmessung](gebietsmessung.md) vergleicht die Abdeckung nach Messpunkt und Gerät.
- [Content prüfen](content.md) verbindet Google-Daten und Crawl-Befunde.
- [Öffentliche HTTPS-Prüfungen freigeben](https-freigabe.md) und [Netzzugriff isolieren](https-netz.md) erläutern die Voraussetzungen für einen Website-Abruf.
- Im [isolierten HTTPS-Labor](https-labor.md) lassen sich Testseiten befristet für eine Prüfung freigeben.
- [Suchvorschläge](autocomplete.md) sind optional. Richte in `autocomplete.json` die direkte Google-Websuche oder einen eigenen Dienst ein. Bestätige jeden Abruf. Gespeicherte Begriffe sind offline nutzbar.
- [KI-Sichtbarkeit und Prompt Explorer](ki-sichtbarkeit.md) erklären die verfügbaren Modelle, Grenzen der Websuche, Preisfreigaben und Belege für einzelne oder geplante Abfragen. Für lokale Modelle erhebt Crawl Foundry keine Gebühr. Antworten lassen sich auch manuell erfassen.

Die Keyword-Recherche nutzt gespeicherte Rankings, hinterlegte Wettbewerber und gemessene Suchanfragen der Search Console. Aktiviere **Verwandte Begriffe einbeziehen**, um weitere Suchanfragen zu denselben Zielseiten zu sehen. Der Reiter erscheint nur, wenn Google die gemeinsame URL für beide Suchanfragen ausgewiesen hat. Er zeigt je Anfrage die Werte der gemeinsamen Seite mit den meisten Impressionen und markiert gespeicherte Begriffe für den gewählten Markt, die Sprache und das Gerät. Beim Speichern einer Anfrage bleiben Impressionen und Durchschnittsposition von Suchvolumen und Rankings getrennt. Kostenpflichtige Bestellungen bleiben deaktiviert. Lokale Simulationen mit PostgreSQL prüfen das [Bestellverfahren](../adr/0002-keyword-orders.md#deutsch).

### Suchanfragen zu einer geprüften Seite finden

Öffne in der **Keyword-Recherche** die **Vorschläge** oder starte unter **Content** in der Suchleistung einer Seite aus dem letzten Site Audit. Wähle die gesamte Website oder eine einzelne Seite. Für eine URL zählen nur die dort tatsächlich erfassten Suchanfragen aus der Search Console. Bei fehlenden Werten bleiben die Zahlen der Gesamtwebsite getrennt. Auch ohne Google-Messung kannst du den Seitentitel als Suchbegriff verwenden.

Die Liste zeigt bis zu zwölf noch nicht gespeicherte Begriffe nach Impressionen. Der Abgleich mit der Datenbank gilt für das gewählte Land, die Sprache und das Gerät bei Google. Die Messwerte der Search Console beziehen sich weiterhin auf alle Länder und Geräte. Filtere nach durchschnittlichen Positionen von 8 bis 20, öffne bis zu fünf Suchen gemeinsam oder speichere die Auswahl in einer Liste. Nach spätestens 100 geprüften Anfragen setzt **Weitere Suchanfragen prüfen** die Suche fort. Bei Auswahl und Speicherung fallen keine externen Abrufe oder Käufe an.

## Beispiel ausprobieren

Verwende Node.js 24.15.0 mit Corepack und pnpm 10.19.0. Starte die Befehle unter Windows oder Linux auf x64 als normaler Benutzer.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

Öffne [die lokale Anwendung](http://127.0.0.1:3100). Wähle **Demo öffnen** und anschließend **garten.example**. Klicke auf **Beispiel prüfen** und bestätige mit **Prüfung starten**. Das Ergebnis erscheint automatisch. Unter **Aufträge** kannst du dieselbe Ergebnis-ID wieder öffnen. Melde dich ab und wähle das Profil mit Leserechten, um die eingeschränkte Ansicht zu prüfen.

Die Demo ist nur vom lokalen Rechner erreichbar. Dort kann jeder ein Beispielprofil wählen. Verwende ausschließlich erfundene Daten. Strg+C beendet die Prozesse und entfernt die temporäre Datenbank. Jeder Start erzeugt neue Identitäten und Ergebnisse.

### Keyword-Abrufe kostenlos testen

Starte die bereits gebaute Webanwendung mit dem folgenden Schalter. Öffne die lokale Adresse, die das Terminal ausgibt. Die Simulation nutzt einen freien Port und der Beispiel-Worker erzeugt die Ergebnisse lokal. Die 10 € Testguthaben, Preise und Buchungen sind fiktiv. Es entstehen keine Kosten. Externe Dienste werden nicht angefragt.

```sh
corepack pnpm demo --simulate-keywords
```

Ergänze `--simulate-market`, um [Marktdaten](../market-supplier.md) mit demselben Testguthaben einzukaufen. Suche in der **Domain-Übersicht** von **garten.example** nach **shop.example**. Wähle **Domain-Daten abrufen** und **Preis prüfen**. Der Testabruf kostet maximal 0,17 € und gilt auch für die Wettbewerbsanalyse. Unter **Backlinks** kannst du Linkdaten separat für maximal 0,09 € testen.

1. Wähle **Demo öffnen** und **garten.example**. Klicke in der **Keyword-Datenbank** auf **Keywords hinzufügen**, gib einige Beispielbegriffe ein und aktiviere **Position beobachten**. Prüfe die Vorschau und speichere die Auswahl.
2. Wähle die Begriffe unter **Rankings** aus. Klicke auf **Daten abrufen** und **Preis prüfen**. Die Vorschau löst keinen Auftrag aus. Mit **Testabruf bestätigen** startest du eine einzelne Messung.
3. Falls du eine einzelne Messung gestartet hast, warte auf das Ergebnis. Für einen [Zeitplan](ranking-zeitplaene.md) prüfst du ein neues Angebot und wählst **Zeitplan einrichten**. Behalte die vorgeschlagenen Obergrenzen, speichere und wähle unter **Geplant** **Jetzt ausführen**. Lass die Demo laufen, bis der Lauf als abgeschlossen erscheint.

Die Simulation läuft nur in dieser temporären Demo. Beim Neustart werden die Daten und das Testguthaben zurückgesetzt.

Der separate [Connect-Test mit zwei lokalen Installationen](connect-test.md) prüft die Kopplung, den Widerruf und die Belege bei einem Verbindungsabbruch.

## Prüfungen wiederholen

```sh
corepack pnpm exec playwright install chromium firefox webkit
corepack pnpm verify
corepack pnpm test:restore
```

Mit ausreichend Arbeitsspeicher für zwei Datenbanken und Browser führt `corepack pnpm test:restore --parallel` dieselben Prüfungen in jeweils zwei Dateien gleichzeitig aus. Standardmäßig laufen sie einzeln. Für die Browserprüfung in `corepack pnpm verify` aktiviert `CF_TEST_PARALLEL=1` dieselbe Parallelisierung.

Für den Tracking-Test nach dem Bau der Anwendung `corepack pnpm test:tracking /pfad/zu/umami` ausführen. Die separate Testinstallation prüft Einwilligung, Besuche, Felddaten, Geräte, Berichte und das Trennen der Verbindung.

Unter Linux brauchen die Browser ihre Systembibliotheken. Fehlt ein Browser, PostgreSQL oder ein Testpaket, schlägt die zugehörige Prüfung fehl. Demo und Tests ignorieren externe Datenbankadressen. Die [Anleitung für Mitwirkende](mitwirken.md) beschreibt die einzelnen Befehle.

Für die Anwendung gilt die [GNU Affero General Public License, Version 3](../../LICENSE).
