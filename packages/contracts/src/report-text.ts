import type { SerpType } from './keywords.ts'

// Texts of customer reports. Reports are stored as text in the language of the client, so the
// server, the scheduled editions and the browser format them from this one catalog. The client
// reads them: they address nobody, so they fit every agreed form of address, and they give no
// orders. Only rsNext… speaks to the person who writes the report.
export type ReportLanguage = 'de' | 'en'

export const reportSectionMessages = {
  rpHeadAudit: ['Site Audit', 'Site audit'],
  rpHeadMonitoring: ['Besucher', 'Visitors'],
  rpHeadSearch: ['Google-Suche', 'Google Search'],
  rpHeadRankings: ['Rankings', 'Rankings'],
  rpHeadCompetition: ['Wettbewerbsanalyse', 'Competitor analysis'],
  rpHeadBacklinks: ['Backlinks', 'Backlinks'],
  rpHeadVisibility: ['KI-Sichtbarkeit', 'AI visibility'],
  rpNoData: [
    'Für diesen Zeitraum liegen keine gespeicherten Daten vor.',
    'No stored data is available for this period.',
  ],
  rsUnchanged: [
    'Gegenüber dem Vergleichszeitraum hat sich nichts verändert.',
    'Nothing changed against the period before.',
  ],
  rsUncompared: [
    'Die gespeicherten Daten reichen noch nicht für einen Vergleich zurück.',
    'The stored data does not reach back far enough to compare yet.',
  ],
  rpMissingOnDate: ['Messung fehlt zum Termin', 'Measurement missing on the date'],
  rpSourceKeywords: ['Keyword-Datenbank', 'Keyword database'],
  rpSourceWork: ['Action Center', 'Action Center'],
  rpOwnText: ['Eigener Text', 'Own text'],
  rpSourceAnswers: ['KI-Check', 'AI check'],
  rpOriginApp: ['Antworten aus den Apps', 'Answers from the apps'],
  rpOriginSearch: ['Antworten aus der Google-Suche', 'Answers from Google Search'],
  rpOriginApi: ['Antworten der KI-Modelle', 'Answers of the AI models'],
  rpDesktop: ['Desktop', 'Desktop'],
  rpKwTracked: ['Beobachtet', 'Tracked'],
  rpKwMeasured: ['Mit Suchergebnissen', 'With results'],
  rpKwTopTen: ['Keywords in den Top 10', 'Keywords in the top 10'],
  rpDmShared: ['Gemeinsame Keywords', 'Shared keywords'],
  rpDmAhead: ['Keywords vor dem Wettbewerber', 'Keywords ahead of the competitor'],
  rpDmBehind: ['Keywords hinter dem Wettbewerber', 'Keywords behind the competitor'],
  rpDmOnlyRival: ['Keywords nur beim Wettbewerber', 'Keywords of the competitor only'],
  rpBlDomains: ['Verweisende Domains', 'Referring domains'],
  rpBlActive: ['Aktiv', 'Active'],
  rpBlNew: ['Neu', 'New'],
  rpBlLost: ['Verloren', 'Lost'],
  rpBlLinks: ['Backlinks', 'Backlinks'],
  rpBlNewDomains: ['Neue Domains', 'New domains'],
  rpBlLostDomains: ['Verlorene Domains', 'Lost domains'],
  rpVisAnswers: ['Antworten', 'Answers'],
  rpVisMentions: ['Antworten mit Nennung', 'Answers with a mention'],
  rpVisCitations: ['Antworten mit Link', 'Answers with a link'],
  rpVitalLcp: ['Laden', 'Loading'],
  rpVitalInp: ['Reaktion', 'Responsiveness'],
  rpVitalCls: ['Stabilität', 'Stability'],
  rpVitalFcp: ['Erster sichtbarer Inhalt', 'First visible content'],
  rpVitalTtfb: ['Erstes Byte', 'First byte'],
  rpVitalCount: [
    '{count, plural, one {# Messung} other {# Messungen}}',
    '{count, plural, one {# measurement} other {# measurements}}',
  ],
  rpVitalCountUnknown: ['Anzahl unbekannt', 'Sample size unknown'],
  rpVitalHelp: [
    'Jeder Wert zeigt das 75. Perzentil (P75) der Messungen für die gesamte Website im angegebenen Zeitraum. Bei wenigen Messungen ist die Aussagekraft begrenzt.',
    'Each value shows the 75th percentile (P75) of measurements across the site during the selected period. Small samples are less reliable.',
  ],
  rpVitalExtra: [
    'FCP und TTFB ergänzen die drei Core Web Vitals.',
    'FCP and TTFB complement the three Core Web Vitals.',
  ],
  rpWork: ['Erledigte Arbeiten', 'Completed work'],
  rpWorkApplied: ['Als umgesetzt markiert', 'Marked as applied'],
  rpWorkOpen: ['Offene Aufgaben', 'Open tasks'],
  rpWorkNext: ['Nächster Schritt', 'Next step'],
  rpWorkDone: ['Erledigt am {date}', 'Done on {date}'],
  rpWorkPage: ['Seite', 'Page'],
  rpWorkState: ['Stand', 'Status'],
  rpWorkFixed: ['Behoben', 'Fixed'],
  rpWorkRemains: ['Problem besteht noch', 'Issue still present'],
  rpWorkUnmeasured: ['Keine Messung im Zeitraum', 'No measurement in this period'],
  rpWorkPending: [
    'Die nächsten Schritte sind noch offene Aufgaben, die bis zum Ende des Zeitraums angelegt wurden.',
    'Next steps are tasks created by the end of the period that are still open.',
  ],
  rpWorkExport: ['Im HTML-Export nachgeprüft', 'Rechecked in HTML export'],
  rpWorkRendered: ['Mit JavaScript nachgeprüft', 'Rechecked with JavaScript'],
  rpFixedRendered: ['Mit JavaScript als behoben bestätigt', 'Confirmed fixed with JavaScript'],
  rpWorkHttp: ['Über HTTP oder HTTPS nachgeprüft', 'Rechecked over HTTP or HTTPS'],
  rpFixedExport: ['Im HTML-Export behoben', 'Fixed in HTML export'],
  rpFixedHttp: ['Über HTTP oder HTTPS als behoben bestätigt', 'Confirmed fixed over HTTP or HTTPS'],
  rpWorkSearch: ['Bei Google nachgemessen', 'Rechecked in Google Search'],
  rpBetter: ['Suchleistung verbessert', 'Search performance improved'],
  rpStable: ['Suchleistung unverändert', 'Search performance unchanged'],
  rpWorse: ['Suchleistung verschlechtert', 'Search performance declined'],
  rpSearchImpact: [
    'Je Aufgabe zählt die Entwicklung der Klicks oder der Position. Ein Anstieg allein belegt keine technische Korrektur.',
    'Each task tracks clicks or position. An improvement alone cannot confirm a technical fix.',
  ],
  rpImpact: ['Wirkung nach 28 Tagen gemessen', 'Impact measured after 28 days'],
  rpImpactMore: ['Danach mehr Klicks aus Google', 'More clicks from Google afterwards'],
  rpImpactFewer: ['Danach weniger Klicks aus Google', 'Fewer clicks from Google afterwards'],
  rpImpactTask: ['Aufgabe', 'Task'],
  rpImpactBefore: ['Klicks 28 Tage davor', 'Clicks in the 28 days before'],
  rpImpactAfter: ['Klicks 28 Tage danach', 'Clicks in the 28 days after'],
  rpImpactChange: ['Veränderung', 'Change'],
  rpImpactName: ['#{number}, umgesetzt am {date}', '#{number}, done on {date}'],
  rpImpactFrom: ['Ergebnis ab {date}', 'Result from {date}'],
  rpImpactNote: ['Hinweis', 'Note'],
  rpImpactPending: ['Messung läuft noch', 'Measurement in progress'],
  rpImpactNoPage: ['Keine Seite angegeben', 'No page specified'],
  rpImpactIncomplete: ['Einzelne Tage fehlen', 'Some days are missing'],
  rpImpactDetail: [
    'Die Wirkung vergleicht je Aufgabe die Klicks auf den geänderten Seiten in 28 Tagen vor und 28 Tagen nach der Umsetzung laut Google Search Console. Andere Änderungen, Saison und Google-Updates können mitwirken. Der Vergleich belegt keine Ursache.',
    'Impact compares, for each task, the clicks on the changed pages in the 28 days before and the 28 days after the change, according to Google Search Console. Other changes, season and Google updates can contribute. The comparison does not prove a cause.',
  ],
  rpWorkLocal: [
    'Korrekturen im HTML-Export belegen keine Änderung an der veröffentlichten Website.',
    'Fixes in an HTML export do not confirm a change on the published website.',
  ],
  rpWorkDetail: [
    'Die Umsetzung zählt ab der Bestätigung im Team. Pro Arbeitspaket zählt nur die jüngste Nachprüfung, sofern sie im Zeitraum liegt und mit dem Ausgangszustand vergleichbar ist. Grundlage sind gespeicherte Belege und Kalendertage in UTC.',
    'Work is counted when the team marks it as applied. Only the latest recheck for each item counts if it falls in this period and can be compared with the baseline. Counts use saved evidence and UTC dates.',
  ],
  rpVitals: ['Core Web Vitals', 'Core Web Vitals'],
  rpVitalsNext: [
    'Drei Fragen entscheiden: Wie schnell laden die wichtigsten Inhalte, wie rasch reagiert die Seite auf Eingaben und bleiben die Elemente beim Laden an ihrem Platz?',
    'Three questions decide: how quickly the main content loads, how fast the page responds to input and whether the elements stay in place while loading.',
  ],
  rpCompetitionSummary: [
    'Der Vergleich mit {domain} umfasst {count, plural, one {einen Suchbegriff} other {# Suchbegriffe}} aus den gespeicherten Google-Ergebnissen für Desktop.',
    'The comparison with {domain} covers {count, plural, one {one search term} other {# search terms}} from saved desktop Google results.',
  ],
  rpRivalChanged: [
    'Der gewählte Wettbewerber ist nicht mehr verfügbar. Der Vergleich zeigt jetzt {domain}.',
    'The selected competitor is no longer available. The comparison now shows {domain}.',
  ],
  rpCompetitionPartial: [
    'Grundlage sind die ersten {shown, number} von {total, number} Suchbegriffen.',
    'This selection is based on the first {shown, number} of {total, number} search terms.',
  ],
  rpCompetitionCheck: [
    'Die nächste Messung zeigt, wie sich die Positionen bei den gemeinsamen Suchbegriffen entwickeln.',
    'The next measurement shows how the positions for shared search terms develop.',
  ],
  rpCompetitionNext: [
    'Vorrang haben die gemeinsamen Suchbegriffe, bei denen der Wettbewerber vor der Website erscheint.',
    'Shared search terms where the competitor outranks the website come first.',
  ],
  rpLinksKeep: [
    'Die nächste Auswertung zeigt, welche Domains neu auf die Website verweisen.',
    'The next report shows which domains have started linking to the website.',
  ],
  rpLinkPartial: [
    'Der gespeicherte Auszug enthält nur einen Teil der Backlinks.',
    'The saved snapshot contains only some of the backlinks.',
  ],
  rpLinkWindow: [
    'Aktive Links zählen zum Bestand am Stichtag. Neue und verlorene Links beziehen sich auf den Messzeitraum.',
    'Active links reflect the inventory at the cutoff date. New and lost links refer to the measurement period.',
  ],
  rpLinkDatabase: ['Linkdatenbank', 'Link database'],
  rpLinkSince: [
    'Verglichen mit dem gespeicherten Stand vom {date}.',
    'Compared with the saved state of {date}.',
  ],
  rpLinkAlone: [
    'Ein früherer Stand zum Vergleichen fehlt. Verlorene Domains nennt erst der nächste.',
    'There is no earlier state to compare with. The next one names lost domains.',
  ],
  rpLinkWorst: [
    'Größter Verlust ist {domain} mit der Autorität {authority} von 100.',
    'The biggest loss is {domain} with an authority of {authority} out of 100.',
  ],
  rpLinkWorstUnrated: ['Verloren ging {domain}.', 'The link from {domain} was lost.'],
  rpLinkNext: [
    'Bei verlorenen Links zählt zuerst, ob die Zielseite noch erreichbar ist.',
    'For lost links the first question is whether the destination still works.',
  ],
  rpQuestionsPartial: [
    'Die Auswahl berücksichtigt {shown, number} von {total, number} Fragen.',
    'The selection covers {shown, number} of {total, number} questions.',
  ],
  rpGerman: ['Deutsch', 'German'],
  rpEnglish: ['Englisch', 'English'],
  rpRankings: [
    '{total, plural, one {Für das beobachtete Keyword liegen Suchergebnisse vor.} other {Für {measured, number} von # beobachteten Keywords liegen Suchergebnisse vor.}} Bei {top, plural, one {einem Keyword} other {# Keywords}} steht die Website unter den ersten zehn organischen Treffern.',
    '{total, plural, one {Search results are available for the tracked keyword.} other {Search results are available for {measured, number} of # tracked keywords.}} The website ranks in the top ten organic results for {top, number} of them.',
  ],
  rpRankingsUnconfirmed: [
    '{count, plural, one {Ein Keyword fehlte} other {# Keywords fehlten}} in der letzten Messung. Dieser Verlust ist noch unbestätigt, deshalb zählt die vorherige Position.',
    '{count, plural, one {One keyword was} other {# keywords were}} missing from the last measurement. This loss is not confirmed yet, so the previous position counts.',
  ],
  rpRankingsNext: [
    'Pro Keyword zählt die letzte Messung im Zeitraum. Keywords ohne Messung bleiben außen vor.',
    'Each keyword uses its last measurement in this period. Keywords without a measurement are left out.',
  ],
  rpAnswers: [
    'Je Frage und KI-Modell zählt die letzte Antwort. {total, plural, one {Eine Antwort wurde ausgewertet.} other {# Antworten wurden ausgewertet.}} {mentions, plural, one {Eine Antwort erwähnt die Marke.} other {# Antworten erwähnen die Marke.}} {cited, plural, one {Eine Antwort verlinkt auf die Website.} other {# Antworten verlinken auf die Website.}}',
    'Only the latest answer for each question and model counts. {total, plural, one {One answer was analysed.} other {# answers were analysed.}} {mentions, plural, one {One answer mentions the brand.} other {# answers mention the brand.}} {cited, plural, one {One answer links to the website.} other {# answers link to the website.}}',
  ],
  rpAnswersPartial: [
    'Die Auswahl umfasst die letzten {shown, number} von {total, number} Messungen.',
    'The selection covers the latest {shown, number} of {total, number} observations.',
  ],
  rpAnswersNext: [
    'Aufschluss geben die Quellen der Antworten: Sie zeigen, auf welche Seiten sich die KI stützt, wenn die Marke vorkommt und wenn sie fehlt.',
    'The sources of the answers tell more: they show which pages the AI relies on when the brand is mentioned and when it is not.',
  ],
} as const satisfies Record<string, readonly [string, string]>

// Chapters with tables and charts, their sources and the measured figures.
export const reportChapterMessages = {
  rpDefault: ['Website-Bericht', 'Website report'],
  rsNextSearch: [
    'Verbinde die Google Search Console, damit Klicks und Suchanfragen in den Bericht kommen.',
    'Connect Google Search Console to bring clicks and queries into the report.',
  ],
  rsNextRankings: [
    'Beobachte Keywords und miss ihre Positionen im gewählten Zeitraum.',
    'Track keywords and measure their positions in the chosen period.',
  ],
  rsNextVisitors: [
    'Verbinde eine Besucherstatistik oder richte das eigene Tracking ein.',
    'Connect a visitor statistic or set up your own tracking.',
  ],
  rsNextAudit: [
    'Starte einen Site Audit im gewählten Zeitraum.',
    'Run a site audit in the chosen period.',
  ],
  rsNextDomains: [
    'Lege einen Wettbewerber an und miss gemeinsame Keywords im gewählten Zeitraum.',
    'Add a competitor and measure shared keywords in the chosen period.',
  ],
  rsNextLinks: [
    'Verweisende Domains der Seite Backlinks kommen in Berichte, sobald der Betreiber sie dafür freigegeben hat.',
    'Referring domains of the backlinks page enter reports once the operator has cleared them for that.',
  ],
  rsNextAi: [
    'Miss die Fragen der KI-Sichtbarkeit im gewählten Zeitraum.',
    'Measure the AI visibility questions in the chosen period.',
  ],
  rsNextLocal: [
    'Miss im Local Tracking ein Gebiet im gewählten Zeitraum.',
    'Measure an area in Local Tracking in the chosen period.',
  ],
  rsNextWork: [
    'Lege eine Aufgabe an oder wähle einen Zeitraum mit erledigten Aufgaben.',
    'Add a task or choose a period with completed tasks.',
  ],
  rsTitleWork: ['Erledigte Arbeit', 'Completed work'],
  rpDefaultIntro: [
    'Dieser Bericht fasst die Ergebnisse für {domain} zusammen. Jeder Abschnitt nennt den Stand der Daten.',
    'This report summarises the results for {domain}. Each section shows the date of its measurements.',
  ],
  rpMeasureClicks: ['Klicks', 'Clicks'],
  rpMeasureImpressions: ['Impressionen', 'Impressions'],
  rpMeasureCtr: ['Klickrate', 'CTR'],
  rpMeasurePosition: ['Ø Position', 'Avg. position'],
  rpMeasureVisitors: ['Besucher', 'Visitors'],
  rpMeasureVisits: ['Besuche', 'Visits'],
  rpMeasureViews: ['Seitenaufrufe', 'Page views'],
  rpMeasureBounce: ['Absprungrate', 'Bounce rate'],
  rpMeasureDuration: ['Ø Besuchsdauer', 'Avg. duration'],
  rpZeroBase: ['Vorher 0', 'Previously 0'],
  rpPoints: ['{value} Pkt.', '{value} pp'],
  rpSeconds: ['{value} s', '{value} s'],
  rpRange: ['{from} bis {to}', '{from} to {to}'],
  rpAvailableFrom: [
    'Messwerte sind erst ab dem {date} verfügbar.',
    'Measurements are available from {date}.',
  ],
  rpPagesChecked: ['Geprüfte Seiten', 'Pages checked'],
  rpErrors: ['Fehler', 'Errors'],
  rpWarnings: ['Warnungen', 'Warnings'],
  rpNotices: ['Hinweise', 'Notices'],
  rpHealth: ['Health Score', 'Health score'],
  rpAuditFallback: ['HTTPS · Nur HTML nach Renderfehler', 'HTTPS · HTML only after rendering failed'],
  rpAuditExport: ['Eigener HTML-Export', 'Own HTML export'],
  rpAuditSample: ['Lokale HTML-Beispiele', 'Local HTML samples'],
  rpAuditRendered: ['HTTPS mit JavaScript', 'HTTPS with JavaScript'],
  rpAuditPublic: ['Öffentliche Website über HTTPS', 'Public site over HTTPS'],
  rpAuditHttps: ['Isoliertes HTTPS-Labor', 'Isolated HTTPS lab'],
  rpAuditPreview: ['Isolierte HTTP-Vorschau', 'Isolated HTTP preview'],
  rpAuditNetwork: ['HTML im isolierten Netzwerk', 'HTML on the isolated network'],
  rpTracking: ['Crawl Foundry Tracking', 'Crawl Foundry Tracking'],
  rpOwnUmami: ['Eigenes Umami', 'Own Umami'],
  rsSrcSearch: ['Search Console', 'Search Console'],
  rsSrcRankings: ['Rankings', 'Rankings'],
  rsSrcVisitors: ['Besucherstatistik', 'Visitor analytics'],
  rsSrcAudit: ['Site Audit', 'Site audit'],
  rsSrcDomains: ['Domain-Übersicht', 'Domain overview'],
  rsSrcAi: ['KI-Sichtbarkeit', 'AI visibility'],
  rsSrcLocal: ['Local Tracking', 'Local tracking'],
  rsSrcWork: ['Erledigte Arbeit', 'Completed work'],
  rsChSummary: ['Zusammenfassung', 'Summary'],
  rsChRankShare: ['Sichtbarkeit und Rankings', 'Visibility and rankings'],
  rsChMovers: ['Gewinner und Verlierer', 'Winners and losers'],
  rsChNewLost: ['Neue und verlorene Suchbegriffe', 'New and lost search terms'],
  rsChNearFirst: ['Kurz vor der ersten Seite', 'Close to page one'],
  rsChCannibal: ['Seiten, die sich gegenseitig bremsen', 'Pages competing with each other'],
  rsChSerp: ['Besondere Suchergebnisse', 'Special search results'],
  rsChSearch: ['Google-Suche', 'Google Search'],
  rsChSearchPages: ['Top-Seiten nach Klicks', 'Top pages by clicks'],
  rsChVisitors: ['Besucher', 'Visitors'],
  rsChHealth: ['Website-Zustand', 'Website health'],
  rsChVitals: ['Ladezeit und Bedienbarkeit', 'Loading and responsiveness'],
  rsChRivals: ['Vergleich mit Wettbewerbern', 'Competitor comparison'],
  rsChLinks: ['Backlinks', 'Backlinks'],
  rsChAi: ['KI-Sichtbarkeit', 'AI visibility'],
  rsChLocal: ['Lokale Sichtbarkeit', 'Local visibility'],
  rsChWork: ['Erledigte Arbeit', 'Completed work'],
  rsClicks: ['Klicks', 'Clicks'],
  rsImpressions: ['Einblendungen', 'Impressions'],
  rsPosition: ['Position', 'Position'],
  rsChange: ['Veränderung', 'Change'],
  rsQuery: ['Suchanfrage', 'Search query'],
  rsPage: ['Seite', 'Page'],
  rsTableCount: ['{shown, number} von {total, number}', '{shown, number} of {total, number}'],
  rsDailyClicks: ['Klicks pro Tag', 'Clicks per day'],
  rsDailyVisits: ['Besuche pro Tag', 'Visits per day'],
  rsDailyViews: ['Seitenaufrufe pro Tag', 'Page views per day'],
  rsVisits: ['Besuche', 'Visits'],
  rsChannel: ['Kanal', 'Channel'],
  rsShare: ['Anteil', 'Share'],
  rsKeyword: ['Suchbegriff', 'Search term'],
  rsBefore: ['Vorher', 'Before'],
  rsNow: ['Jetzt', 'Now'],
  rsDomain: ['Domain', 'Domain'],
  rsAuthority: ['Autorität', 'Authority'],
  rsState: ['Zustand', 'State'],
  rsDate: ['Datum', 'Date'],
  rsNew: ['Neu', 'New'],
  rsLost: ['Verloren', 'Lost'],
  rsService: ['Dienst', 'Service'],
  rsAnswers: ['Antworten', 'Answers'],
  rsMentioned: ['Genannt', 'Mentioned'],
  rsLinked: ['Verlinkt', 'Linked'],
  rsSearchPagesText: [
    '{count, plural, one {Eine Seite erhielt} other {# Seiten erhielten}} Klicks aus der Google-Suche. Die Tabelle zeigt die stärksten.',
    '{count, plural, one {One page received} other {# pages received}} clicks from Google Search. The table shows the strongest.',
  ],
  rsMoversText: [
    '{up, plural, one {Ein Suchbegriff stieg} other {# Suchbegriffe stiegen}}, {down, plural, one {einer fiel} other {# fielen}} seit Beginn des Zeitraums.',
    '{up, plural, one {One search term rose} other {# search terms rose}}, {down, plural, one {one fell} other {# fell}} since the start of the period.',
  ],
  rsMoversLast: [
    '{up, plural, one {Ein Suchbegriff stieg} other {# Suchbegriffe stiegen}}, {down, plural, one {einer fiel} other {# fielen}} gegenüber der vorigen Messung.',
    '{up, plural, one {One search term rose} other {# search terms rose}}, {down, plural, one {one fell} other {# fell}} since the previous measurement.',
  ],
  rsNearText: [
    '{count, plural, one {Ein Suchbegriff steht} other {# Suchbegriffe stehen}} auf Platz 11 bis 20. Schon kleine Verbesserungen können sie auf die erste Seite bringen.',
    '{count, plural, one {One search term ranks} other {# search terms rank}} in positions 11 to 20. Even small improvements can move them to page one.',
  ],
  rsSummaryText: [
    '{chapters, plural, one {Ein Kapitel} other {# Kapitel}} aus {sources, plural, one {einer Quelle} other {# Quellen}}, alle aus gespeicherten Messungen.',
    '{chapters, plural, one {One chapter} other {# chapters}} from {sources, plural, one {one source} other {# sources}}, all from stored measurements.',
  ],
  rsAllSources: ['Alle Quellen', 'All sources'],
  rsDataUntil: ['Daten bis {date}', 'Data until {date}'],
  rsNewLostText: [
    '{fresh, plural, one {Ein Suchbegriff kam} other {# Suchbegriffe kamen}} neu in die Top 100, {lost, plural, one {einer fiel} other {# fielen}} heraus.',
    '{fresh, plural, one {One search term entered} other {# search terms entered}} the top 100, {lost, plural, one {one dropped} other {# dropped}} out.',
  ],
  rsCannibalText: [
    'Bei {count, plural, one {einem Suchbegriff} other {# Suchbegriffen}} ranken mehrere eigene Seiten oder die Zielseite hat gewechselt. Eine klare Zielseite je Begriff hilft.',
    'For {count, plural, one {one search term} other {# search terms}} multiple pages from the site rank or the ranking page changed. One clear target page per term helps.',
  ],
  rsSerpText: [
    'Bei so vielen Suchbegriffen zeigt Google besondere Elemente wie KI-Antworten, Snippets oder Kartenpakete.',
    'For this many search terms Google shows special elements such as AI answers, snippets or map packs.',
  ],
  rsLocalText: [
    '{areas, plural, one {Eine Gebietsmessung} other {# Gebietsmessungen}} im Zeitraum. In {share} der Messpunkte steht die Website unter den ersten drei.',
    '{areas, plural, one {One area measurement} other {# area measurements}} in the period. The website ranks in the top three at {share} of the points.',
  ],
  rsPages: ['Seiten', 'Pages'],
  rsElement: ['Element', 'Element'],
  rsKeywords: ['Suchbegriffe', 'Search terms'],
  rsOwn: ['Eigene Website', 'Own website'],
  rsArea: ['Gebiet', 'Area'],
  rsTop3Share: ['In Top 3', 'In top 3'],
  rsAverageRank: ['Ø Platz', 'Avg. position'],
  rsGroupTop3: ['Platz 1–3', 'Positions 1–3'],
  rsGroup4to10: ['Platz 4–10', 'Positions 4–10'],
  rsGroup11to20: ['Platz 11–20', 'Positions 11–20'],
  rsGroup21to100: ['Platz 21–100', 'Positions 21–100'],
  rsGroupNone: ['Nicht rankend', 'Not ranking'],
  rpThrough: ['Der letzte Tag ist bis {time} UTC erfasst.', 'The last day is covered up to {time} UTC.'],
  rpNoDayValues: [
    '{available, number} von {total, number} Tagen mit vollständigen Tageswerten. Fehlende oder angebrochene Tage bleiben offen.',
    '{available, number} of {total, number} days have full daily readings. Missing or partial days remain blank.',
  ],
  rpDaily: [
    'Die Zahlen beruhen auf den gespeicherten Tageswerten.',
    'Figures come from the saved daily readings.',
  ],
  rpDailyTraffic: [
    'Die Zahlen beruhen auf Tageswerten. Wiederkehrende Besucher lassen sich über mehrere Tage nicht eindeutig zählen.',
    'Figures come from daily readings. They cannot distinguish returning visitors across days.',
  ],
  rpMeasured: ['Messzeitraum {period}', 'Measurement period {period}'],
  rpSiteAudit: [
    '{pages, plural, one {Eine Seite wurde geprüft.} other {# Seiten wurden geprüft.}} Der Site Audit ergab {errors, plural, one {einen Fehler} other {# Fehler}} und {warnings, plural, one {eine Warnung} other {# Warnungen}}.',
    'The site audit checked {pages, plural, one {one page} other {# pages}} and found {errors, plural, one {one error} other {# errors}} and {warnings, plural, one {one warning} other {# warnings}}.',
  ],
  rpRenderedAudit: [
    'Die Prüfung erfasste den Seiteninhalt nach der isolierten Ausführung von JavaScript. Externe Dienste und nachgeladene Daten waren gesperrt.',
    'The audit covered the page after running JavaScript in isolation. External services and additional data requests were blocked.',
  ],
  rpFallbackAudit: [
    'Die JavaScript-Prüfung konnte nicht abgeschlossen werden. Die Ergebnisse beruhen ausschließlich auf dem über HTTPS abgerufenen HTML.',
    'Rendering did not finish. The results only cover the original HTML served over HTTPS.',
  ],
  rpPublicAudit: [
    'Die Prüfung erfasste das über HTTPS ausgelieferte HTML der öffentlichen Website. JavaScript wurde nicht ausgeführt.',
    'The audit covered the public HTML served over HTTPS. JavaScript was disabled.',
  ],
  rpNetworkAudit: [
    'Die Prüfung lief im isolierten Netzwerk. Der Stand der veröffentlichten Website kann abweichen.',
    'The audit ran on an isolated network. The published website may differ.',
  ],
  rpExportAudit: [
    'Die Ergebnisse beziehen sich auf den geprüften HTML-Export. Der Stand der veröffentlichten Website kann abweichen.',
    'The results apply to the HTML export. The published website may differ.',
  ],
  rpIncomplete: [
    'Die Prüfung deckt nur einen Teil der Website ab.',
    'The audit covers only part of the website.',
  ],
  rpIssues: [
    'Als Nächstes sind die betroffenen Seiten an der Reihe. Eine weitere Prüfung zeigt danach, ob die Änderungen wirken.',
    'The affected pages come next. Another audit then shows whether the changes work.',
  ],
  rpRepeat: [
    'Nach der nächsten Änderung an der Website lohnt sich eine neue Prüfung.',
    'After the next change to the website a new audit is worthwhile.',
  ],
  rpPartial: [
    'Google hat für diesen Zeitraum nur vorläufige oder unvollständige Zahlen geliefert.',
    'Google returned preliminary or incomplete figures for this period.',
  ],
  rpPrior: ['Vergleich mit {period}', 'Compared with {period}'],
  rpSearchNext: [
    'Potenzial haben Suchanfragen, die oft eingeblendet und selten angeklickt werden.',
    'Queries that appear often and are rarely clicked have potential.',
  ],
  rpTrafficNext: [
    'Der Vergleich der meistbesuchten Seiten mit den Einstiegsseiten zeigt, wo Besuche beginnen und wohin sie führen.',
    'Comparing the most viewed pages with the entry pages shows where visits begin and where they lead.',
  ],
  rpCheckSource: [
    'Der letzte Abruf ist fehlgeschlagen. Die Zahlen stammen vom letzten erfolgreichen Abruf.',
    'The latest fetch failed. Figures are from the last successful fetch.',
  ],
  rpSourcePaused: [
    'Die Verbindung ist nach der Wiederherstellung pausiert. Die Zahlen stammen vom letzten erfolgreichen Abruf.',
    'The connection is paused after a restore. Figures are from the last successful fetch.',
  ],
  rpOlder: [
    'Die Messwerte stammen aus einem älteren Abruf.',
    'These measurements come from an older fetch.',
  ],
} as const satisfies Record<string, readonly [string, string]>

export const serpMessages = {
  rkSerpAi: ['KI-Übersicht', 'AI overview'],
  rkSerpSnippet: ['Hervorgehobenes Snippet', 'Featured snippet'],
  rkSerpLocal: ['Lokale Ergebnisse', 'Local results'],
  rkSerpMap: ['Karte', 'Map'],
  rkSerpQuestions: ['Nutzer fragen auch', 'People also ask'],
  rkSerpImages: ['Bilder', 'Images'],
  rkSerpVideo: ['Videos', 'Videos'],
  rkSerpShortVideo: ['Kurzvideos', 'Short videos'],
  rkSerpAds: ['Anzeigen', 'Ads'],
  rkSerpSitelinks: ['Sitelinks', 'Sitelinks'],
  rkSerpFaq: ['FAQ', 'FAQ'],
  rkSerpShopping: ['Shopping', 'Shopping'],
  rkSerpProducts: ['Beliebte Produkte', 'Popular products'],
  rkSerpNews: ['Schlagzeilen', 'Top stories'],
  rkSerpKnowledge: ['Knowledge Panel', 'Knowledge panel'],
  rkSerpX: ['X-Beiträge', 'X posts'],
  rkSerpRelated: ['Ähnliche Suchanfragen', 'Related searches'],
  rkSerpForums: ['Diskussionen und Foren', 'Discussions and forums'],
  rkSerpCarousel: ['Karussell', 'Carousel'],
  rkSerpAnswer: ['Antwortbox', 'Answer box'],
  rkSerpReviews: ['Google-Rezensionen', 'Google reviews'],
  rkSerpPerspectives: ['Perspektiven', 'Perspectives'],
} as const satisfies Record<string, readonly [string, string]>

// Names of the result page elements. Rare provider types without a name of their own show
// their provider code.
export const serpNames: Partial<Record<SerpType, keyof typeof serpMessages>> = {
  ai_overview: 'rkSerpAi',
  featured_snippet: 'rkSerpSnippet',
  local_pack: 'rkSerpLocal',
  map: 'rkSerpMap',
  people_also_ask: 'rkSerpQuestions',
  images: 'rkSerpImages',
  video: 'rkSerpVideo',
  short_videos: 'rkSerpShortVideo',
  paid: 'rkSerpAds',
  sitelinks: 'rkSerpSitelinks',
  faq: 'rkSerpFaq',
  shopping: 'rkSerpShopping',
  popular_products: 'rkSerpProducts',
  top_stories: 'rkSerpNews',
  knowledge_graph: 'rkSerpKnowledge',
  twitter: 'rkSerpX',
  related_searches: 'rkSerpRelated',
  discussions_and_forums: 'rkSerpForums',
  carousel: 'rkSerpCarousel',
  answer_box: 'rkSerpAnswer',
  google_reviews: 'rkSerpReviews',
  perspectives: 'rkSerpPerspectives',
}

const catalog = { ...reportSectionMessages, ...reportChapterMessages, ...serpMessages }
export type ReportLabel = keyof typeof catalog
export type ReportTranslate = (key: ReportLabel, args?: Args) => string
type Args = Record<string, string | number>

// The section texts use plain, number and plural arguments only. The editor's
// message catalog formats the same strings with its full ICU implementation.
function closing(text: string, start: number) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
  }
  throw new Error('Unbalanced message')
}
function render(text: string, args: Args, language: ReportLanguage, count?: number): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? ''
    if (char === '#' && count !== undefined) out += count.toLocaleString(language)
    else if (char !== '{') out += char
    else {
      const end = closing(text, i)
      const inner = text.slice(i + 1, end)
      i = end
      const [name = '', type, ...rest] = inner.split(',')
      const value = args[name.trim()]
      if (type === undefined) out += String(value)
      else if (type.trim() === 'number') out += Number(value).toLocaleString(language)
      else {
        const n = Number(value)
        const body = rest.join(',')
        const options = new Map<string, string>()
        for (let at = 0; at < body.length;) {
          const open = body.indexOf('{', at)
          if (open < 0) break
          const stop = closing(body, open)
          options.set(body.slice(at, open).trim(), body.slice(open + 1, stop))
          at = stop + 1
        }
        const branch =
          options.get('=' + n) ??
          options.get(new Intl.PluralRules(language).select(n)) ??
          options.get('other') ??
          ''
        out += render(branch, args, language, n)
      }
    }
  }
  return out
}
export function reportText(language: ReportLanguage): ReportTranslate {
  return (key, args = {}) => render(catalog[key][language === 'de' ? 0 : 1], args, language)
}
