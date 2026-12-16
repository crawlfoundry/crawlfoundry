# Changes

## Unreleased

- Site Audit crawls are repeatable. The same website and page limit check the same pages in the same order. Pages up to 2 MiB are now checked instead of skipped above 512 KiB. A crawl also reads the sitemap and checks listed pages without links last, so orphan pages are found. A run that stopped early no longer reports weakly linked or orphan pages. Each run states its page limit, checked pages and why it ended, for example `page_limit 500`. Comparing two runs also counts findings over the pages both runs checked. Download a run as CSV with one row per page and finding, as CSV for a single finding, or as a compact JSON or Markdown brief for agents with guidance and every affected URL.
- Site-Audit-Crawls sind wiederholbar. Dieselbe Website mit demselben Seitenlimit prüft dieselben Seiten in derselben Reihenfolge. Seiten bis 2 MiB werden jetzt geprüft, statt ab 512 KiB übersprungen zu werden. Ein Crawl liest auch die Sitemap und prüft dort gelistete Seiten ohne Link zuletzt, sodass verwaiste Seiten gefunden werden. Ein vorzeitig beendeter Lauf meldet keine schwach verlinkten oder verwaisten Seiten mehr. Jeder Lauf nennt Seitenlimit, geprüfte Seiten und den Grund für sein Ende, zum Beispiel `page_limit 500`. Der Vergleich zweier Läufe zählt Befunde zusätzlich nur über die Seiten, die beide Läufe geprüft haben. Ein Lauf lässt sich als CSV mit einer Zeile je Seite und Befund, als CSV für einen einzelnen Befund oder als kompakte JSON- oder Markdown-Übersicht für Agenten mit Hinweisen und allen betroffenen URLs herunterladen.

- Crawl your website from Site Audit with **New crawl**. One dialog chooses the page limit up to 5,000 pages (the whole website up to 5,000 pages preselected), crawl website, sitemap only, URL list or uploaded HTML files, and optional paths and click depth. Every member with write access can start it. Operator approval, owner proof and per-run confirmation are no longer needed. Owner verification stays optional and shows **Owner confirmed**. While a crawl runs, the button shows its progress and opens the run. The header now holds the run selector, **New crawl** and **More** with the export. Audit alerts moved to Settings → Crawler. Operators enable the fetch service with `CF_SITE_CRAWL=1` and `CF_CRAWL_CONTACT`.
- Crawle deine Website im Site Audit mit **Neuer Crawl**. Ein Dialog wählt Seitenlimit bis 5.000 Seiten (Vorauswahl die ganze Website bis 5.000 Seiten), Website crawlen, nur Sitemap, URL-Liste oder HTML-Dateien hochladen und optional Pfade und Klicktiefe. Jedes Mitglied mit Schreibrecht kann ihn starten. Betreiberfreigabe, Inhabernachweis und Bestätigung je Lauf entfallen. Der Inhabernachweis bleibt optional und zeigt **Inhaber bestätigt**. Während ein Crawl läuft, zeigt der Knopf den Fortschritt und öffnet den Lauf. Im Kopfbereich stehen jetzt Laufauswahl, **Neuer Crawl** und **Mehr** mit dem Export. Die Prüfhinweise stehen unter Einstellungen → Crawler. Betreiber schalten den Abrufdienst mit `CF_SITE_CRAWL=1` und `CF_CRAWL_CONTACT` ein.

- Large public Site Audits run about three times faster. The crawler uses up to three connections per website and respects its Crawl-delay. When a website limits requests, the audit slows down and pauses instead of stopping, then checks only sitemap pages and names the reason for missing pages. In the audit form, choose **Sitemap only** or paste your own URL list. A worker runs several audits at once, so a long audit no longer blocks a short one, and a run continues after a crash without checking recorded pages again.
- Große öffentliche Site Audits laufen etwa dreimal so schnell. Der Crawler nutzt je Website bis zu drei Verbindungen und beachtet ihr Crawl-delay. Begrenzt eine Website die Anfragen, wird die Prüfung langsamer und pausiert, statt abzubrechen, prüft dann nur Sitemap-Seiten und nennt den Grund für fehlende Seiten. Im Prüfformular wählst du **Nur die Sitemap** oder fügst eine eigene URL-Liste ein. Ein Worker führt mehrere Prüfungen gleichzeitig aus. Eine lange Prüfung blockiert daher keine kurze mehr, und nach einem Absturz setzt ein Lauf fort, ohne erfasste Seiten erneut zu prüfen.

- A public HTML Site Audit with owner verification now checks up to 5,000 pages instead of 25. Choose the page limit in the audit form. 500 is preselected. Without owner verification an audit checks up to 100 pages. The running audit shows checked and planned pages and continues after a worker restart without fetching recorded pages again. Path rules accept 50 included and 100 excluded paths. JavaScript rendering covers up to ten pages. Scheduled audit series keep their limit of 25 pages.
- Ein öffentliches HTML-Site-Audit mit Inhabernachweis prüft jetzt bis zu 5.000 statt 25 Seiten. Das Seitenlimit wählst du im Prüfformular. Vorausgewählt sind 500. Ohne Inhabernachweis prüft ein Audit bis zu 100 Seiten. Die laufende Prüfung zeigt geprüfte und geplante Seiten und setzt nach einem Neustart des Workers fort, ohne erfasste Seiten erneut abzurufen. Pfadregeln nehmen 50 einbezogene und 100 ausgeschlossene Pfade auf. JavaScript-Rendering umfasst bis zu zehn Seiten. Geplante Prüfserien behalten ihr Limit von 25 Seiten.

- MCP and API read keys stay valid until you revoke them, so a connected agent no longer needs a new key every hour. Optionally choose an end date of 30 days, 90 days or one year. New keys start with `cfk_`. Under Settings → Access each key shows its rights and when it was last used. Keys issued earlier keep their one-hour end date.
- MCP- und API-Leseschlüssel gelten jetzt bis zum Widerruf. Ein verbundener Agent braucht also nicht mehr stündlich einen neuen Schlüssel. Wahlweise endet ein Schlüssel nach 30 Tagen, 90 Tagen oder einem Jahr. Neue Schlüssel beginnen mit `cfk_`. Unter Einstellungen → Zugriff zeigt jeder Schlüssel seine Rechte und seine letzte Nutzung. Früher ausgestellte Schlüssel behalten ihr Ablaufdatum nach einer Stunde.

- Import up to 200 keywords at once, typed, pasted, from a CSV file or from Domain overview. Compare up to 20 competitors. The trend chart still draws five lines. Measure rankings in France, Spain, Italy, the Netherlands, Belgium and Portugal. Up to 200 work packages can be open per website. Applied and declined packages no longer count. Rankings older than 400 days or beyond the newest 365 measurements keep their position, while the full result list is removed.
- Importiere bis zu 200 Keywords auf einmal, eingetippt, eingefügt, als CSV oder aus der Domain-Übersicht. Vergleiche bis zu 20 Wettbewerber. Die Verlaufsgrafik zeigt weiter fünf Linien. Miss Rankings auch in Frankreich, Spanien, Italien, den Niederlanden, Belgien und Portugal. Je Website können bis zu 200 Arbeitspakete offen sein. Umgesetzte und abgelehnte Pakete zählen nicht mehr mit. Bei Rankings, die älter als 400 Tage sind oder über die neuesten 365 Messungen hinausgehen, bleibt die Position erhalten, die vollständige Trefferliste wird entfernt.

- If Site Audit receives an unexpected response and detects a newer app version, choose **Reload** to open the same view with the new version.
- Wenn das Site Audit eine unerwartete Antwort erhält und eine neuere App-Version erkennt, öffnet **Neu laden** dieselbe Ansicht mit der neuen Version.

- In a free single public HTML audit, select **Check resource status** to request the HTTP status of up to eight local image, CSS and JavaScript paths per run. Each path receives at most one extra GET request without following redirects. Contents are not stored. Results appear in the URL details under Performance → Images and resources. The Site Audit overview groups checked pages by their last HTTP status and opens 4xx and 5xx pages in the inventory.
- In einer kostenlosen öffentlichen HTML-Einzelprüfung fragt **Ressourcenstatus prüfen** je Lauf für bis zu acht lokale Bild-, CSS- und JavaScript-Pfade den HTTP-Status ab. Je Pfad erfolgt höchstens ein zusätzlicher GET-Abruf ohne Weiterleitungen. Inhalte werden nicht gespeichert. Die Ergebnisse stehen im URL-Beleg unter Leistung → Bilder und Ressourcen. Die Übersicht des Site Audits gruppiert geprüfte Seiten nach ihrem letzten HTTP-Status und öffnet Seiten mit 4xx und 5xx im Inventar.

- In Site Audit, find pages with one referring page or no links from the main content. Open an incoming link or the shortest click path directly from the results. Request suggestions for pages that could link to a weakly linked URL. Review the ten most common internal link texts of the filtered links. Click depth and page details rank pages by internal authority from 0 to 100 within the audited pages.
- Im Site Audit findest du Seiten mit nur einer Quellseite oder ohne Links aus dem Haupttext. Öffne direkt die eingehenden Links oder den kürzesten Klickpfad. Lass dir für schwach verlinkte URLs passende Quellseiten vorschlagen. Prüfe die zehn häufigsten internen Linktexte der gefilterten Links. Klicktiefe und Seitendetail ordnen Seiten nach interner Autorität von 0 bis 100 innerhalb der geprüften Seiten.

- In Domain overview history, keywords found only in the earlier or only in the newer of two complete exports appear separately. They do not count as ranking gains or losses.
- Im Verlauf der Domain-Übersicht stehen Keywords nur im früheren oder nur im neueren von zwei vollständigen Exporten getrennt. Sie zählen nicht als Rankinggewinne oder -verluste.

- The optional JavaScript renderer tests itself once with a local offline document before it reports ready. If the test fails, it does not start.
- Der optionale JavaScript-Renderer testet sich vor der Bereitmeldung einmal mit einem lokalen Offline-Dokument. Scheitert der Test, startet er nicht.

- In Site Audit, limit scheduled audits by click depth, paths and sitemap, group performance by URL pattern and keep a partial report when a free public audit stops early. It contains only the pages saved before the interruption. A new audit never starts automatically.
- Im Site Audit grenzt du geplante Audits nach Klicktiefe, Pfaden und Sitemap ein, gruppierst die Performance nach URL-Mustern und behältst einen Teilbericht, wenn ein kostenloses öffentliches Audit vorzeitig endet. Er enthält nur die vor der Unterbrechung gesicherten Seiten. Ein neues Audit startet nie automatisch.

- In Domain overview, select keywords across ranking filters or from a keyword gap and send them to the keyword database or rank tracking. Pick competitors for a comparison. Deleting a report preserves the receipt. Confirm a fresh quote to buy the same data again.
- In der Domain-Übersicht kannst du Keywords über mehrere Filter hinweg oder aus einer Keyword-Lücke auswählen und in die Keyword-Datenbank oder ins Tracking übernehmen. Wähle Wettbewerber für einen Vergleich aus. Beim Löschen eines Berichts bleibt der Beleg erhalten. Ein erneuter Einkauf braucht eine neue Preisbestätigung.

- Compare JSON-LD coverage across two saved audits and open the underlying URLs. Search and sort all saved rows in the additional domain and link tables.
- Vergleiche die JSON-LD-Abdeckung zweier Prüfungen und öffne die zugehörigen URLs. In den zusätzlichen Domain- und Linktabellen kannst du alle gespeicherten Zeilen durchsuchen und sortieren.

- In Domain overview and Backlinks, add single modules such as totals, monthly history, top pages, competitors, keyword gap, paid keywords, anchor texts and referring domains. Each request shows quantity, price and budget first and needs your confirmation. Saved results open for free and stay separate from your snapshots.
- In der Domain-Übersicht und bei den Backlinks kannst du einzelne Module wie Gesamtwerte, Monatsverlauf, Top-Seiten, Wettbewerber, Keyword-Lücke, Anzeigen-Keywords, Ankertexte und verweisende Domains ergänzen. Jeder Abruf zeigt vorab Menge, Preis und Budget und braucht deine Bestätigung. Gespeicherte Ergebnisse öffnest du kostenlos. Sie bleiben von deinen Messständen getrennt.

- Choose the number of rows up to the operator limit. Each completed month counts as one row. The domain ranking history has a higher base price and unit price than the other domain reports. Each comparison domain in a keyword gap is a separate purchase.
- Wähle die Zeilenzahl bis zum Limit des Betreibers. Jeder abgeschlossene Monat zählt als eine Zeile. Für den Rankingverlauf der Domain gelten höhere Grund- und Stückpreise als für die übrigen Domainberichte. Jede Vergleichsdomain einer Keyword-Lücke ist ein eigener Einkauf.

- Schedule the standard domain snapshot weekly or monthly with a limit per check and in total. Pause or end the schedule at any time. Resuming needs a new confirmation.
- Plane wöchentliche oder monatliche Domainabfragen mit einem Höchstbetrag je Termin und einem Gesamtlimit. Pausiere oder beende den Zeitplan jederzeit. Das Fortsetzen braucht eine neue Bestätigung.

- Save up to five audit profiles per site to prefill single audits. Profiles hold no consent and cannot start an audit. In-app audit alerts report failed, blocked, partial or missed runs and finding thresholds for the audience you choose.
- Speichere je Website bis zu fünf Audit-Profile, die einzelne Audits vorausfüllen. Profile enthalten keine Zustimmung und starten kein Audit. Audit-Hinweise in der App melden fehlgeschlagene, blockierte, unvollständige oder verpasste Läufe und Schwellen für Befunde an die gewählte Zielgruppe.

- Compare page performance by URL group with the share of URLs that have a P75 value. Rule set 4 adds checks across pages of the same run, such as duplicates, canonical and language targets, redirect chains and thin content. Older runs keep their rules and remain comparable only for unchanged rules.
- Vergleiche die Performance nach URL-Gruppe mit dem Anteil der URLs mit P75-Wert. Regelsatz 4 prüft Seiten desselben Laufs untereinander, etwa auf Duplikate, Canonical- und Sprachziele, Weiterleitungsketten und dünne Inhalte. Ältere Läufe behalten ihre Regeln und bleiben nur bei unveränderten Regeln vergleichbar.

- Restrict an individual public audit to selected paths and a click depth. Exclusions apply to redirects and optional resources. Reports flag limited coverage.
- Du kannst einzelne öffentliche Audits auf bestimmte Pfade und eine Klicktiefe eingrenzen. Ausschlüsse gelten auch für Weiterleitungen und zusätzliche Ressourcen. Der Bericht kennzeichnet die begrenzte Abdeckung.

- When the homepage offers few links, a single public audit can use the site's XML sitemap to find more pages within the same limit. The URL detail shows which pages came from the sitemap.
- Wenn die Startseite nur wenige Links enthält, kannst du bei einem einzelnen öffentlichen Audit die XML-Sitemap hinzunehmen. Das Seitenlimit bleibt gleich. Im URL-Detail erkennst du Seiten aus der Sitemap.

- Public HTTPS audits can now check content generated by JavaScript on up to three pages with an optional local browser. If rendering fails, the report marks any HTML fallback as partial. Page details flag repeated titles, descriptions and main headings, problematic canonical targets and missing language return links when both pages were observed.
- Öffentliche HTTPS-Audits können mit einem optionalen lokalen Browser JavaScript-Inhalte auf bis zu drei Seiten prüfen. Scheitert die Ausführung, kennzeichnet der Bericht die HTML-Auswertung als Teilergebnis. In den Seitendetails siehst du gleiche Titel, Beschreibungen und Hauptüberschriften sowie auffällige Canonical-Ziele und fehlende Rückverweise zwischen geprüften Sprachversionen.

- Self-hosted teams can approve SEO purchases on their own account. Check the estimated USD cost and remaining local budget before ordering. Receipts show the actual external cost even when a delivery is missing.
- Im Eigenbetrieb kannst du SEO-Daten über das eigene Konto bestellen. Prüfe vorab den geschätzten USD-Betrag und dein verbleibendes lokales Budget. Der Beleg zeigt die tatsächlich berechneten Kosten auch bei ausbleibender Lieferung.

- Search results show the actual measured depth when a page has fewer organic results. A verified global backlink snapshot remains available when you switch markets within the same workspace.
- Bei weniger organischen Treffern zeigt die Suche die tatsächlich geprüfte Tiefe. Ein bestätigter weltweiter Backlink-Stand bleibt beim Marktwechsel im selben Workspace verfügbar.

- In “All jobs”, filter website audits, keyword and ranking requests, domain and backlink purchases and AI queries across your websites. See how long each finished job took, including wait time. Open a receipt to check delivery, the approved limit and actual charges.
- In „Alle Aufträge“ kannst du Site Audits, Keyword- und Ranking-Aufträge, Domain- und Linkkäufe sowie KI-Abfragen über deine Websites hinweg filtern. Für beendete Aufträge siehst du die Dauer einschließlich Wartezeit. Der Beleg zeigt auch den Lieferstatus, den freigegebenen Höchstbetrag und die abgerechneten Kosten.

- Review the cost of each domain or backlink request before placing it. Open saved results for free, see the spending limit and check a missing receipt without ordering twice. Keyword requests show their price components. Scheduled rankings show the maximum per run and for the whole plan.
- Prüfe vor jedem Einkauf von Domain- oder Linkdaten den Preis und dein verfügbares Budget. Öffne vorhandene Ergebnisse kostenlos und prüfe fehlende Belege ohne erneute Bestellung. Keyword-Abfragen zeigen die einzelnen Preisbestandteile. Bei Ranking-Zeitplänen siehst du die Höchstbeträge je Termin und für die gesamte Laufzeit.

- Fetch the latest licensed domain or link snapshot after reviewing the destination and zero-cost limit. Follow traffic estimates across dates, inspect competitor gaps down to ranking pages, and compare referring domains separately from individual links. Filter by exact host or anchor text.
- Rufe nach Prüfung von Ziel und Kostenlimit den neuesten lizenzierten Domain- oder Linkstand für 0 € ab. Vergleiche Traffic-Schätzungen im Zeitverlauf, prüfe Keyword-Lücken bis zur Trefferseite und vergleiche verweisende Domains getrennt von einzelnen Links. Filtere nach genauem Host oder Linktext.

- Save matching domain and backlink snapshots together. Retry just the missing snapshot after a partial save.
- Übernimm passende Domain- und Linkdaten gemeinsam. Fehlt eine Bestätigung, kannst du den offenen Stand einzeln nachholen.

- Compare impression shares for pages observed for the same search query. Changes in the leading page require comparable data for both periods.
- Vergleiche die Anteile der Impressionen für Seiten zur gleichen Suchanfrage. Ein Wechsel der führenden Seite setzt vergleichbare Daten für beide Zeiträume voraus.

- Switch direct web suggestions on or off independently of analytics, Google credentials and the market catalogue. Check the optional services separately after startup.
- Schalte direkte Webvorschläge unabhängig von Besucheranalyse, Google-Zugängen und Marktkatalog ein oder aus. Prüfe die optionalen Dienste nach dem Start einzeln.

- Select a domain or link snapshot prepared for your website by the operator. Save it once and reuse the receipt in the domain, competitor and backlink views. The catalogue requires no network access.
- Übernimm einen vom Betreiber für deine Website freigegebenen Domain- oder Linkstand. Nutze denselben Beleg in der Domain-Übersicht, im Wettbewerb und bei den Backlinks. Der Katalog funktioniert ohne externen Netzzugang.

- Compare landing page changes across catalogue pages, follow a group of up to five competing domains and check conflicting HTTP evidence for individual links.
- Vergleiche frühere Zielseiten über alle Katalogseiten, wähle bis zu fünf Wettbewerber aus und prüfe widersprüchliche HTTP-Angaben am einzelnen Link.

- In the local payment demo, review a top-up, confirm it separately and follow holds, refunds and disputes on the original receipt. No real money is involved.
- Prüfe in der lokalen Demo eine Aufladung, bestätige die Testzahlung separat und verfolge Sperren, Erstattungen und Streitfälle am ursprünglichen Beleg. Es fließt kein echtes Geld.

- Inspect historical results for a particular ranking check. Open the competitor comparison with the same market, device, depth and date range.
- Öffne frühere Treffer einer Positionsmessung und wechsle mit demselben Markt, Gerät, derselben Prüftiefe und demselben Zeitraum zur Wettbewerbsanalyse.

- Schedule a set of tracked keywords separately from a one-off check. Review the cost limit, pause, resume or end the plan and inspect each delivery. This is available with simulated pricing.
- Plane wiederkehrende Positionsmessungen getrennt von Einzelprüfungen. Prüfe die Kostenobergrenze, pausiere oder beende den Plan und öffne die Ergebnisse je Termin. Dafür steht ein simulierter Tarif zur Verfügung.

- Read imported rankings and links via REST and MCP with an explicit, website-specific grant. Existing keys retain their original scope.
- Lies importierte Rankings und Links über REST und MCP mit einer eigenen Freigabe für die gewählte Website. Bestehende Schlüssel behalten ihren bisherigen Umfang.

- Review a public HTTPS site through a separately configured, isolated fetch service. An operator must enable the service and approve the destination first.
- Prüfe öffentliche HTTPS-Seiten über einen separaten, isolierten Abrufdienst. Der Betreiber muss den Dienst aktivieren und das Ziel vorab freigeben.

- Import dated domain rankings and links. Review organic and paid results separately, compare competitors and trace each result to its source. See existing measurements and pending work before confirming new keyword orders.
- Importiere datierte Rankings und Links. Prüfe organische und bezahlte Treffer getrennt, vergleiche Wettbewerber und verfolge Ergebnisse bis zur Quelle. Sieh vor der Bestätigung neuer Keyword-Aufträge, was bereits gemessen wurde oder noch läuft.

- Turn a measured search loss into an assigned task. Save the original page and dates, review the outcome and open the task from a draft report.
- Übernimm einen gemessenen Suchverlust als Aufgabe. Halte die betroffene Seite und den Zeitraum fest, weise die Aufgabe zu und prüfe das Ergebnis. Im Berichtsentwurf kannst du die Aufgabe direkt öffnen.

- Compare Google search and traffic on shared dates with each source's time zone in view. Export the selected search window and explore queries that appeared only in earlier months. Choose direct web suggestions or a gateway during installation.
- Vergleiche Google-Suche und Besucher für dieselben Tage mit Angabe der Zeitzonen. Exportiere den gewählten Suchzeitraum und verfolge auch Suchanfragen, die nur in früheren Monaten vorkamen. Wähle beim Einrichten zwischen direkten Suchvorschlägen und einem eigenen Dienst.

- Choose 7 days or 1, 2, 3, 6, 12 or 16 calendar months in the header. Search Console and Umami can save matching totals, daily readings and breakdowns. Open a landing page in its latest audit and review the findings.
- Wähle in der Kopfzeile 7 Tage oder 1, 2, 3, 6, 12 oder 16 Kalendermonate. Search Console und Umami können dazu Summen, Tageswerte und Tabellen speichern. Öffne eine Zielseite direkt im letzten Audit und prüfe ihre Befunde.

- Explore saved search results in Domain overview, compare up to five competitors and inspect ranking changes and backlinks. Check a list of keywords against existing data before deciding what to track.
- Untersuche gespeicherte Suchergebnisse in der Domain-Übersicht, vergleiche bis zu fünf Wettbewerber und prüfe Ranking-Veränderungen und Backlinks. Gleiche eine Keyword-Liste mit vorhandenen Daten ab und entscheide dann, welche Begriffe du beobachten möchtest.

- Open a Search Console query in keyword research or a landing page in index inspection. Fetch sitemaps before the first search clicks and review rich result issues. Larger reports flag incomplete sections.
- Öffne Suchanfragen aus der Search Console in der Keyword-Recherche und Zielseiten in der Indexprüfung. Rufe Sitemaps schon vor den ersten Klicks ab und prüfe Fehler bei Rich-Suchergebnissen. Größere Berichte kennzeichnen unvollständige Bereiche.

- Compare four visitor metrics and daily trends. Explore pages, sources, countries, devices, events and live visits. Check the installed tracking script in Site Audit.
- Vergleiche vier Besucherkennzahlen und den Tagesverlauf. Untersuche Seiten, Quellen, Länder, Geräte, Ereignisse und aktuelle Besuche. Prüfe das Messskript direkt im Site Audit.

- Connect a visitor service or Search Console. Review reporting periods, compare search terms and landing pages, and enable a daily report per connection. Browse page-level Web Vitals with local tracking.
- Verbinde einen Besucherdienst oder die Search Console. Vergleiche Zeiträume, Suchanfragen und Zielseiten und aktiviere auf Wunsch den täglichen Abruf je Verbindung. Lokales Tracking zeigt Web Vitals für einzelne Seiten.

- Choose files for a local audit. Compare matching page sets, review link paths, titles and structured data, and bring up to three public URLs into Google index inspection. Save and compare individual results on request.
- Wähle Dateien für die lokale Prüfung aus. Vergleiche gleiche Seitenumfänge, prüfe Linkwege, Titel und strukturierte Daten und übernimm bis zu drei öffentliche URLs in die Google-Indexprüfung. Speichere und vergleiche einzelne Ergebnisse auf Wunsch.

- Research keywords from saved queries, compare rankings, review page content and plan corrections. Reports can include evidence of work and can be shared with assigned customers. Manage team access, personal display settings and connected services.
- Recherchiere Keywords anhand gespeicherter Suchanfragen, vergleiche Rankings, prüfe Seiteninhalte und plane Korrekturen. Ergänze Berichte um Arbeitsnachweise und gib sie für zugeordnete Kunden frei. Verwalte Teamzugriffe, persönliche Anzeigeoptionen und verbundene Dienste.

- Find unsaved queries for one audited page. Review its own Google measurements, open up to five searches and save a selection without buying additional data.
- Finde ungespeicherte Suchanfragen zu einer geprüften Seite. Prüfe deren eigene Google-Messwerte, öffne bis zu fünf Suchen und speichere eine Auswahl ohne Datenzukauf.

- Check measurement coverage before preparing a report. Preview changes to team access and future report recipients before moving a website to a different customer.
- Prüfe den Messstand vor dem Erstellen eines Berichts. Sieh vor einem Kundenwechsel, wie sich der Teamzugriff ändert und wer künftig Berichte erhalten kann.

- Register a website, inspect public files, compare a correction and explore URLs and filtered findings. Owners can configure a site, issue and revoke temporary read access, and follow jobs beyond the latest fifty. Restore clears obsolete backup health.
- Eigene Website anlegen, öffentliche Dateien prüfen, Korrekturen vergleichen und URLs sowie gefilterte Befunde öffnen. Inhaber können Vorgaben speichern, Lesezugänge ausstellen und widerrufen und auch ältere Aufträge finden. Nach dem Wiederherstellen wird der Sicherungsstand neu bewertet.

- Check a sample website and follow its status across tabs. Read the same result from the audit API and a workspace-bound MCP client.
- Prüfe eine Beispielwebsite und verfolge den Stand in mehreren Tabs. Lies dasselbe Ergebnis über die Audit-API und einen an die Website gebundenen MCP-Client.
