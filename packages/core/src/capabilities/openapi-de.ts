// Zod descriptions shared by REST operations. Keep the MCP schema unchanged.
const descriptions: Record<string, string> = {
  'id from actions_list, view suggestions.': 'Kennung aus actions_list.',
  'Keyword IDs from keywords_list with filter.question=true.':
    'Keyword-Kennungen aus keywords_list mit filter.question=true.',
  'IDs from link_suggestions.': 'Kennungen aus link_suggestions.',
  'Replaces the whole text, so read the entry with knowledge_get first.':
    'Ersetzt den ganzen Text. Lies den Eintrag vorher mit knowledge_get.',
  'Up to 20 saved businesses. Save one with local_save first.':
    'Bis zu 20 gespeicherte Unternehmen. Speichere sie zuerst mit local_save.',
  'A saved grid from local_get (view grids). Leave out to name a place with the other fields.':
    'Gespeichertes Raster aus local_get. Lass die Angabe weg, wenn du den Ort selbst festlegst.',
  'Left out: everything but links. links: single links with address and anchor text, needed for backlinks_verify.':
    'Ohne Angabe alles außer links. Für backlinks_verify brauchst du links mit Adresse und Linktext.',
  'An address a person allowed for reports, see propose_recipients of reports_save.':
    'Eine für Berichte freigegebene Adresse aus POST /report-recipients.',
  'A looked-up result page, from serp_get with view lookups.':
    'Eine abgefragte Ergebnisseite aus serp_get.',
  'own, or the ID of the client from sites_list.': 'own oder die Kundenkennung aus sites_list.',
  'Created if it does not exist.': 'Wird bei Bedarf angelegt.',
  'The question as a person would ask it.': 'Die Frage in deinen eigenen Worten.',
  'Only with filter.': 'Nur zusammen mit filter.',
  'Addresses, paths or IDs of pages.': 'Adressen, Pfade oder Kennungen der Seiten.',
  'version of the keyword as you read it.': 'Zuletzt gelesene Version des Keywords.',
  'Or filter.': 'Alternativ kannst du filter verwenden.',
  'Not these. Only with filter.': 'Diese ausschließen. Nur zusammen mit filter.',
  '-clicks if left out.': 'Ohne Angabe -clicks.',
  '-created if left out.': 'Ohne Angabe -created.',
  '-writtenAt if left out: newest first.': 'Ohne Angabe -writtenAt, neueste zuerst.',
  '0 to 100.': '0 bis 100.',
  '1 if left out.': 'Ohne Angabe 1.',
  '10 if left out.': 'Ohne Angabe 10.',
  'A day of days. The newest page if left out.': 'Tag aus days. Ohne Angabe die neueste Seite.',
  'A Google, B studies, C practitioners, D one.':
    'A für Google, B für Studien, C für Praxisberichte, D für eine einzelne Quelle.',
  'A group for questions. null removes it.': 'Thema für Fragen. Mit null entfernst du es.',
  'A measured day. The newest answers if left out.': 'Messtag. Ohne Angabe die neuesten Antworten.',
  'A measuredAt from positions. Left out: the newest.':
    'measuredAt aus den Positionen. Ohne Angabe die neueste Messung.',
  'A name from channels.': 'Ein Name aus channels.',
  'A page of the website, for every keyword it ranked for.':
    'Seite deiner Website für alle Keywords, für die sie erschien.',
  'A page or a domain from the views cited_pages and cited_domains.':
    'Seite oder Domain aus den zitierten Quellen.',
  'A part of the address.': 'Teil der Adresse.',
  'A question, from ai_prompts_list.': 'Kennung der Frage aus GET /ai/prompts.',
  'A saved keyword. Leave out to name any phrase instead.':
    'Gespeichertes Keyword. Lass es für einen freien Begriff weg.',
  'A watched keyword. Give this, keywordId or url.':
    'Beobachtetes Keyword. Gib phrase, keywordId oder url an.',
  'A word or phrase.': 'Wort oder Wortgruppe.',
  'add puts into a list, tag adds a tag. A list or tag that does not exist yet is created. plan sets several fields at once.':
    'add für eine Liste, tag für einen Tag, plan für mehrere Felder. Fehlende Listen und Tags werden angelegt.',
  'Address of the page, or its path.': 'Adresse oder Pfad der Seite.',
  'Address or path of a page.': 'Adresse oder Pfad einer Seite.',
  'Address or path of the page, such as /blog/roses.': 'Adresse oder Pfad der Seite, etwa /blog/rosen.',
  'Address, path or ID of a page.': 'Adresse, Pfad oder Kennung einer Seite.',
  'Address, path or ID of the page.': 'Adresse, Pfad oder Kennung der Seite.',
  'Adds clicks and impressions per day by device or country.':
    'Klicks und Impressionen pro Tag nach Gerät oder Land.',
  'Adds tasks hidden for 30 days.': 'Zeigt auch für 30 Tage ausgeblendete Aufgaben.',
  'Adds the course of every topic in these steps.':
    'Zeigt den Verlauf jedes Themas in diesen Schritten.',
  'Adds the first results of every point, up to 20.': 'Die ersten Treffer jedes Punkts, höchstens 20.',
  'Adds the stored monthly search volumes.': 'Zeigt auch gespeicherte monatliche Suchvolumen.',
  'Against the audit before.': 'Vergleich mit dem vorherigen Audit.',
  'Agent of the team.': 'Agent im Team.',
  'All cards to hide on the overview.': 'Alle Karten, die du in der Übersicht ausblenden möchtest.',
  'All fields together narrow the choice. cpcMin and cpcMax in cents.':
    'Alle Angaben grenzen die Auswahl ein. cpcMin und cpcMax in Cent.',
  'All fields together narrow the choice. cpcMin and cpcMax in cents. place adds local volume.':
    'Alle Angaben grenzen die Auswahl ein. cpcMin und cpcMax in Cent, place für lokales Suchvolumen.',
  'all if left out. phone and desktop are measured apart.':
    'Ohne Angabe all. Handy und Computer werden getrennt gemessen.',
  'All search queries this page was shown for. Not with query.':
    'Alle Suchanfragen, zu denen diese Seite erschien. Nicht zusammen mit query.',
  'All watched ones if left out.': 'Ohne Angabe alle beobachteten.',
  'Also the values behind the charts.': 'Auch die Werte zu den Diagrammen.',
  'An older comparison, from audit_start. Left out: the newest one.':
    'Älterer Vergleich aus POST /site-comparison. Ohne Angabe der neueste.',
  'An older measurement of the same series. The one right before if left out.':
    'Ältere Messung derselben Reihe. Ohne Angabe die direkt davor.',
  'An older research of the same country and language.':
    'Ältere Recherche für dasselbe Land und dieselbe Sprache.',
  'Any phrase, together with market and language.': 'Freier Begriff mit market und language.',
  'Any UUID. The same one again answers with the first run instead of starting another.':
    'Beliebige Kennung im UUID-Format. Mit derselben Kennung erhältst du wieder den ersten Lauf.',
  'app, search or api. All of them if left out.': 'app, search oder api. Ohne Angabe alle.',
  'appearance: kind of result.': 'appearance für die Art des Treffers.',
  'As when the page was bought. The country if left out.':
    'Wie beim Kauf der Seite. Ohne Angabe das Land.',
  'asc from the first request, the usual order.':
    'Mit asc beginnst du bei der ersten Anfrage. Das ist die Voreinstellung.',
  'Audits of the last days. All if left out.': 'Audits der letzten Tage. Ohne Angabe alle.',
  'auto: the best one for each task.': 'auto wählt das beste Modell je Aufgabe.',
  'bing: at least one place ahead at Bing. google: at least one place ahead at Google. only: Bing names it, Google does not.':
    'bing oder google für mindestens einen Platz Vorsprung bei dieser Suche. Mit only nur Treffer bei Bing.',
  'breakdown if left out.': 'Ohne Angabe breakdown.',
  'Calendar months up to now. 12 if left out.': 'Kalendermonate bis heute. Ohne Angabe 12.',
  'Changes this one. Left out: adds one, which needs on.':
    'Ändert diesen Eintrag. Ohne Angabe legst du mit on einen neuen an.',
  'changes, tasks of the Action Center, or jobs such as crawls and measurements.':
    'Änderungen, Aufgaben aus dem Action Center oder Läufe wie Crawls und Messungen.',
  'Checks whether it appears in title and introduction.':
    'Prüft, ob der Begriff im Titel und in der Einleitung steht.',
  'Chooses the keywords. All if left out.': 'Auswahl der Keywords. Ohne Angabe alle.',
  'cited: linked in the answer. read: only opened for it. Both if left out.':
    'cited für verlinkte Seiten, read für nur gelesene. Ohne Angabe beide.',
  'cited: pages an answer links to. read: pages an assistant opened without a link. cited if left out.':
    'cited für verlinkte Seiten, read für nur gelesene. Ohne Angabe cited.',
  'Clicks against the period before.': 'Klicks im Vergleich zum vorherigen Zeitraum.',
  'Clicks from the homepage.': 'Klicks ab der Startseite.',
  'clicks if left out, the largest first.': 'Ohne Angabe clicks, größte zuerst.',
  'clicks if left out.': 'Ohne Angabe clicks.',
  'Column of the board.': 'Spalte der Tafel.',
  'Compares the newest page up to this day. The page before if left out.':
    'Vergleicht die neueste Seite bis zu diesem Tag. Ohne Angabe die vorherige Seite.',
  'confirmed if left out. suggested: found in search results, nobody decided yet.':
    'Ohne Angabe confirmed. Mit suggested siehst du noch unbestätigte Vorschläge aus Suchergebnissen.',
  'Country of the search, such as DE.': 'Land der Suche, etwa DE.',
  'Country the business is looked up in, such as DE.': 'Land der Betriebssuche, etwa DE.',
  'Counts only findings of this severity.': 'Nur Befunde dieser Schwere zählen.',
  'csv if left out.': 'Ohne Angabe csv.',
  'day: only links, up to 400 days.': 'day nur für Links, bis zu 400 Tage.',
  'day: up to 100 days. Fits the period if left out.':
    'Mit day bis zu 100 Tage. Ohne Angabe passend zum Zeitraum.',
  'Days up to today. 90 if left out.': 'Tage bis heute. Ohne Angabe 90.',
  'Decisions of the team are kept as decision.': 'Entscheidungen des Teams stehen unter decision.',
  'Depth of a directory, 1 if left out.': 'Tiefe des Ordners. Ohne Angabe 1.',
  'desktop if left out.': 'Ohne Angabe desktop.',
  'Domain of the competitor.': 'Domain des Wettbewerbers.',
  'Domain or ID of one website.': 'Domain oder Kennung einer Website.',
  'Domain or ID. Left out: all.': 'Domain oder Kennung. Ohne Angabe alle.',
  'domains if left out.': 'Ohne Angabe domains.',
  'Domains to compare.': 'Domains für den Vergleich.',
  'dropped: left the index. gained: entered it.':
    'dropped für aus dem Index entfernte Seiten, gained für neu aufgenommene.',
  'Each entry is the last stored day of its step.':
    'Je Eintrag der letzte gespeicherte Tag des Abschnitts.',
  'Ends on the last day with data. Not with from and to.':
    'Endet am letzten Tag mit Daten. Lass from und to weg.',
  'Ends on the last day with data. The last full month if nothing is given.':
    'Endet am letzten Tag mit Daten. Ohne Angabe der letzte vollständige Monat.',
  'Ends today. Not with from and to.': 'Endet heute. Lass from und to weg.',
  'Every word must occur.': 'Alle Wörter müssen vorkommen.',
  'excluded: every status but indexed.': 'excluded für jeden Stand außer indexed.',
  'Explicit latitude and longitude. Required for every new grid, also with businessId.':
    'Breiten- und Längengrad. Für jedes neue Raster erforderlich, auch mit businessId.',
  'Fields of each row, or all.': 'Felder jeder Zeile oder all für alle.',
  'Filter by responsibility of the connected user.':
    'Nach Zuständigkeit der verbundenen Person filtern.',
  'findings: the audit found something. errors: status 400 or higher.':
    'findings für Seiten mit Befunden, errors ab Antwortcode 400.',
  'First day, with to.': 'Erster Tag. Gib auch to an.',
  'First folder, such as /blog/.': 'Erster Ordner, etwa /blog/.',
  'Folder to open, / if left out.': 'Ordner zum Öffnen. Ohne Angabe /.',
  'Follows the brands in this topic through all measurements.':
    'Verfolgt die Marken dieses Themas über alle Messungen.',
  'For breakdown, page if left out.': 'Für breakdown ohne Angabe page.',
  'For citations. pages if left out.': 'Für Zitate. Ohne Angabe pages.',
  'From the list of saved lists.': 'Kennung einer gespeicherten Liste.',
  'Group by tool (default), site, current customer or result.':
    'Nach Werkzeug (tool), Website (site), aktuellem Kunden oder Ergebnis gruppieren. Ohne Angabe tool.',
  'How many organic results, 10 if left out.': 'Anzahl der unbezahlten Treffer. Ohne Angabe 10.',
  'How many weeks of the course, 25 if left out.': 'Wochen im Verlauf. Ohne Angabe 25.',
  'How often it measures in all, 1 if left out.': 'Gesamtzahl der Messungen. Ohne Angabe 1.',
  'ID from reports_get with view recipients.': 'Kennung aus der Empfängerliste.',
  'ID of a topic with own: true from the view topics.':
    'Kennung eines eigenen Themas mit own gleich true.',
  'ID of an audit or its number in the app. The latest if left out.':
    'Kennung des Audits oder seine Nummer in der App. Ohne Angabe das neueste.',
  'ID of the report from reports_get with view list.': 'Kennung des Berichts aus GET /reports.',
  'ID of the run from audit_start.': 'Kennung des gestarteten Laufs.',
  'IDs from view recipients of schedules_list. Usually the person behind this connection.':
    'Kennungen aus der Empfängerliste. Üblicherweise die Person hinter der Verbindung.',
  'ignored domains leave the profile and the link gaps. none takes the mark away.':
    'ignored entfernt Domains aus Profil und Linklücken. none hebt die Markierung auf.',
  'In a tool more than six months by day come by week.':
    'Über sechs Monate werden Tageswerte je Woche zusammengefasst.',
  'Includes subdomains.': 'Einschließlich Subdomains.',
  'Informational findings.': 'Hinweise.',
  'Language of the answer.': 'Sprache der Antwort.',
  'Language of the explanations, en if left out.': 'Sprache der Erklärungen. Ohne Angabe en.',
  'Language of the search.': 'Sprache der Suche.',
  'Last day it counts, null for no end.': 'Letzter gültiger Tag, null für unbegrenzt.',
  'Last day on which it counts.': 'Letzter gültiger Tag.',
  'Last day, with from. A later one ends today.':
    'Letzter Tag. Gib auch from an. Ein späterer Tag zählt bis heute.',
  'Later audit, latest if left out.': 'Späteres Audit. Ohne Angabe latest.',
  'leave: no work for now. open takes that back.':
    'leave für vorerst keine Arbeit, open zum Wiederöffnen.',
  'Leaves out assistants that do not answer in this language.':
    'Nur Assistenten, die in dieser Sprache antworten.',
  'linking_domains if left out.': 'Ohne Angabe linking_domains.',
  'Links to the page (incoming) or from it (outgoing).':
    'Links zur Seite (incoming) oder von ihr (outgoing).',
  'Links to the page or from it.': 'Links zur Seite oder von ihr.',
  'Looks for the largest loss from this day until to, instead of changeDate.':
    'Suche den größten Verlust ab diesem Tag bis to anstelle von changeDate.',
  'losers if left out.': 'Ohne Angabe losers.',
  'markdown for findings only. csv if left out.': 'markdown nur für Befunde. Ohne Angabe csv.',
  'md if left out.': 'Ohne Angabe md.',
  'md: one Markdown text to work from.': 'Mit md erhältst du einen Markdown-Text zum Weiterarbeiten.',
  'Measured changes included in the click totals.': 'Gemessene Änderungen in den Klickzahlen.',
  'mentions: stored AI answers about a topic. brand: what AI says about a brand. prompt: one question to several assistants.':
    'mentions für Antworten zu einem Thema, brand für Aussagen zu einer Marke, prompt für eine Frage an mehrere Assistenten.',
  'metrics and serp: keywords. tracking: rankings. area: local rankings. marketLinks: backlinks.':
    'metrics und serp für Keywords, tracking für Rankings, area für lokale Rankings und marketLinks für Backlinks.',
  'mobile if left out.': 'Ohne Angabe mobile.',
  'More entries and longer texts.': 'Mehr Einträge und längere Texte.',
  'Most days side by side, 12 if left out.': 'Höchstzahl der Tage nebeneinander. Ohne Angabe 12.',
  'Name of a keyword list.': 'Name einer Keyword-Liste.',
  'Name of a topic of its own.': 'Name eines eigenen Themas.',
  'Name of a town, such as München or Frankfurt.': 'Stadtname, etwa München oder Frankfurt.',
  'Name of the profile.': 'Name des Profils.',
  'Name shown next to the domain, null removes it.': 'Name neben der Domain. Mit null entfernst du ihn.',
  'Needed for everything but history.': 'Für alle außer history erforderlich.',
  'new: only in run, if left out. gone: only in other. both.':
    'new nur in run, gone nur in other, both in beiden. Ohne Angabe new.',
  'Number of the check.': 'Nummer der Prüfung.',
  'Number of the research, as research_get lists it.': 'Nummer der Recherche aus GET /research-runs.',
  'observed: a model ran the search. stated: it only named it.':
    'Mit observed hat das Modell gesucht, mit stated die Suche nur genannt.',
  'Of a comparison, from chrome_speed with view competitor_pages.': 'Kennung aus GET /site-comparison.',
  'Of a comparison, from serp_benchmark or the view benchmarks.':
    'Kennung eines gespeicherten Vergleichs.',
  'Of a stored course, from the view trends.': 'Kennung eines gespeicherten Verlaufs.',
  'Of a stored result page, from the view lookups.': 'Kennung einer gespeicherten Ergebnisseite.',
  'Of the check, as backlinks_verify answers it.': 'Kennung aus der Linkprüfung.',
  'One market and device of a keyword, by its ID or its phrase if only one of them is watched.':
    'Land und Gerät eines Keywords. Gib die Kennung an oder bei nur einer Beobachtung den Begriff.',
  'One measurement, from history of the view profile.': 'Eine Messung aus dem Verlauf des Profils.',
  'One order with its receipt. Requires buy.': 'Ein Auftrag mit Beleg. Du brauchst das Kaufrecht.',
  'One page as address or path, such as /shop. Left out: the whole website.':
    'Adresse oder Pfad, etwa /shop. Ohne Angabe die gesamte Website.',
  'One page as address or path.': 'Adresse oder Pfad einer Seite.',
  'Only addresses that contain this text.': 'Nur Adressen mit diesem Text.',
  'Only agents that work for this website, by domain or ID.':
    'Nur Agenten dieser Website. Gib Domain oder Kennung an.',
  'Only anchors that link to this page: address, path or ID.':
    'Nur Linktexte mit dieser Zielseite. Gib Adresse, Pfad oder Kennung an.',
  'Only answers of this assistant.': 'Nur Antworten dieses Assistenten.',
  'Only answers of this class.': 'Nur Antworten dieser Gruppe.',
  'Only checks of this website. All others if left out.':
    'Nur Prüfungen dieser Website. Ohne Angabe alle übrigen.',
  'Only comparisons for this saved keyword.': 'Nur Vergleiche für dieses gespeicherte Keyword.',
  'Only comparisons with this looked-up result page.':
    'Nur Vergleiche mit dieser abgerufenen Ergebnisseite.',
  'Only domains up to this value.': 'Nur Domains bis zu diesem Wert.',
  'Only entries in this state.': 'Nur Einträge mit diesem Stand.',
  'Only files below this folder, like src/pages/.': 'Nur Dateien in diesem Ordner, etwa src/pages/.',
  'Only for comparison.': 'Nur zum Vergleichen.',
  'Only for duel, required there.': 'Nur für duel erforderlich.',
  'Only for type custom.': 'Nur für type custom.',
  'Only Google Maps measurements of this business.': 'Nur Messungen dieses Betriebs in Google Maps.',
  'Only groups with several own pages for a keyword.':
    'Nur Gruppen mit mehreren eigenen Seiten je Keyword.',
  'Only keywords whose elements changed in the period.':
    'Nur Keywords mit geänderten Elementen im Zeitraum.',
  'Only links from this referring domain and its subdomains.':
    'Nur Links von dieser Domain und ihren Subdomains.',
  'Only links of this page: address, path or ID.':
    'Nur Links dieser Seite. Gib Adresse, Pfad oder Kennung an.',
  'Only links with exactly this text. An empty value: links without text.':
    'Nur Links mit genau diesem Text. Leer für Links ohne Text.',
  'Only names that contain this text.': 'Nur Namen mit diesem Text.',
  'Only pages below this folder, such as /blog/.': 'Nur Seiten in diesem Ordner, etwa /blog/.',
  'Only pages below this path, such as /blog/.': 'Nur Seiten unter diesem Pfad, etwa /blog/.',
  'Only pages below, such as /blog/.': 'Nur Seiten in diesem Ordner, etwa /blog/.',
  'Only pages of this website, as level=domains names it.':
    'Nur Seiten dieser Website aus level=domains.',
  'Only pages with a lab measurement.': 'Nur Seiten mit Labormessung.',
  'Only pages with at least this many clicks.': 'Nur Seiten mit mindestens so vielen Klicks.',
  'Only pages with keywords that rose or fell.': 'Nur Seiten mit gestiegenen oder gefallenen Keywords.',
  'Only pages with this advice.': 'Nur Seiten mit dieser Empfehlung.',
  'Only pages with this finding.': 'Nur Seiten mit diesem Befund.',
  'Only pages with this many clicks in Google Search in 30 days, the most first. fields with clicks shows them.':
    'Mindestens so viele Klicks in der Google-Suche in 30 Tagen, die meisten zuerst. Wähle clicks in fields.',
  'Only pages with this part, such as ai_overview.':
    'Nur Seiten mit diesem Bestandteil, etwa ai_overview.',
  'Only paths that contain this text.': 'Nur Pfade mit diesem Text.',
  'Only paths with this text.': 'Nur Pfade mit diesem Text.',
  'Only questions about this brand.': 'Nur Fragen zu dieser Marke.',
  'Only questions of this topic.': 'Nur Fragen zu diesem Thema.',
  'Only reports that repeat, or only the others.': 'Nur wiederkehrende Berichte oder nur die übrigen.',
  'Only reviewed, currently valid entries are returned.': 'Nur bestätigte, aktuell gültige Einträge.',
  'Only rows that contain this text.': 'Nur Zeilen mit diesem Text.',
  'Only runs of this schedule.': 'Nur Läufe dieses Zeitplans.',
  'Only skills that fit these words.': 'Nur Anleitungen zu diesen Wörtern.',
  'Only steps after this one, lastStep of the answer before.':
    'Nur spätere Schritte. Gib lastStep aus der letzten Antwort an.',
  'Only the lists of this domain.': 'Nur Listen dieser Domain.',
  'Only the series this measurement belongs to.': 'Nur die Reihe dieser Messung.',
  'Only these folders, such as /blog.': 'Nur diese Ordner, etwa /blog.',
  'Only these questions.': 'Nur diese Fragen.',
  'Only these websites.': 'Nur diese Websites.',
  'Only this finding, with its pages instead of examples.':
    'Nur dieser Befund mit seinen Seiten statt Beispielen.',
  'Only this one, by its ID from assistants.': 'Nur dieser Assistent mit der Kennung aus assistants.',
  'Only this page, whatever scope and reason say.': 'Nur diese Seite, unabhängig von scope und reason.',
  'Only this question, from ai_prompts_list.': 'Nur diese Frage aus GET /ai/prompts.',
  'Only unread ones.': 'Nur ungelesene Einträge.',
  'Only what differs. Usual: Mondays (1) at 06:00 Europe/Berlin, watch daily, keywords monthly.':
    'Nur Abweichungen. Üblich sind montags um 06:00 Uhr in Berlin, bei watch täglich, bei keywords monatlich.',
  'Only what was asked for in the name of your person.': 'Nur Anfragen in deinem Namen.',
  'Only with verification.': 'Nur mit Prüfung.',
  'open if left out.': 'Ohne Angabe open.',
  'own website, rival or other.': 'Eigene Website, Wettbewerber oder andere.',
  'Own website: only domains this source knows. links: market data, search: Search Console import, visits: own visitors.':
    'Für deine Website nur Domains dieser Quelle. links für Marktdaten, search für Search Console, visits für eigene Besucher.',
  'own_pages, also if left out: several own pages rank for one keyword. wrong_page: another page ranks than planned. same_results: two keywords share most results, so one page may serve both.':
    'own_pages für mehrere eigene Seiten je Keyword, wrong_page für eine andere als die geplante Seite, same_results für zwei Keywords mit weitgehend gleichen Treffern. Ohne Angabe own_pages.',
  'page if left out.': 'Ohne Angabe page.',
  'page.next of the answer before. Keep the other fields. Leave it out once page.note says the list changed.':
    'Übernimm page.next aus der letzten Antwort und behalte die übrigen Angaben bei. Wenn page.note eine Änderung meldet, beginne ohne cursor.',
  'Pages measured in the lab per audit.': 'Labormessungen je Audit.',
  'Pages the usual values come from. same_kind if left out: pages of the kind of the own one. all if that kind is unknown or fewer than three pages share it.':
    'Ohne Angabe same_kind für Seiten wie deine eigene. Bei unbekannter Art oder weniger als drei ähnlichen Seiten gilt all.',
  'Pages with findings (issues), errors or none (clean).':
    'Seiten mit Befunden (issues), Fehlern (errors) oder ohne Befund (clean).',
  'Pages with new or with fixed findings.': 'Seiten mit neuen oder behobenen Befunden.',
  'Part of a long text, 1 if left out.': 'Teil eines langen Texts. Ohne Angabe 1.',
  'Part of a name or a seed.': 'Teil eines Namens oder Ausgangsbegriffs.',
  'Part of a name or domain.': 'Teil eines Namens oder einer Domain.',
  'Part of an address, domain or anchor text.': 'Teil einer Adresse, Domain oder eines Linktexts.',
  'Part of goal, subject, page or number.': 'Teil von Ziel, Thema, Seite oder Nummer.',
  'Part of the address.': 'Teil der Adresse.',
  'Part of the anchor text or address.': 'Teil des Linktexts oder der Adresse.',
  'Part of the domain or address.': 'Teil der Domain oder Adresse.',
  'Part of the domain or name.': 'Teil der Domain oder des Namens.',
  'Part of the keyword or domain.': 'Teil des Keywords oder der Domain.',
  'Part of the keyword, instead of search in filter.':
    'Teil des Keywords anstelle von search in filter.',
  'Part of the keyword.': 'Teil des Keywords.',
  'Part of the name or address.': 'Teil des Namens oder der Adresse.',
  'Part of the name or the address.': 'Teil des Namens oder der Adresse.',
  'Part of the question or the brand.': 'Teil der Frage oder Marke.',
  'Part of the question.': 'Teil der Frage.',
  'pdf if left out.': 'Ohne Angabe pdf.',
  'people, programs or one key of the summary.':
    'people, programs oder ein Schlüssel aus der Übersicht.',
  'position if left out. change: largest losses first.':
    'Ohne Angabe position. Mit change die größten Verluste zuerst.',
  'previous if left out. With interval, include the earlier course.':
    'Ohne Angabe previous. Mit interval siehst du auch den früheren Verlauf.',
  'query if left out.': 'Ohne Angabe query.',
  'Read citations and sources from this offset.': 'Zitate und Quellen ab dieser Stelle lesen.',
  'Reads on from this character.': 'Ab diesem Zeichen weiterlesen.',
  'referrer: the websites visitors come from. entry: the first page of a visit.':
    'referrer für Herkunftsseiten, entry für die erste Seite eines Besuchs.',
  'Repeat a lost call with the same UUID, it counts once.':
    'Wiederhole eine verlorene Anfrage mit derselben Kennung. Sie zählt einmal.',
  'Reports whose period reaches this day or later.':
    'Berichte, deren Zeitraum frühestens an diesem Tag endet.',
  'Reports whose period starts on this day or before.':
    'Berichte, deren Zeitraum spätestens an diesem Tag beginnt.',
  'Required for second_source.': 'Für second_source erforderlich.',
  'Rows of each kind, 5 if left out.': 'Zeilen je Art. Ohne Angabe 5.',
  'Run ID, required for study only.': 'Kennung des Laufs. Nur für study erforderlich.',
  'Runs the scripts of every page.': 'Führt die Skripte jeder Seite aus.',
  'slow: a value is not good. few: too few visits. unread: not fetched yet.':
    'slow für schlechte Werte, few für zu wenige Besuche, unread für noch nicht geladene Werte.',
  'Smallest change that counts. More than 5 places is 6.':
    'Kleinste Änderung, die zählt. Für mehr als fünf Plätze gib 6 an.',
  'Smallest number won or lost.': 'Mindestens so viele gewonnene oder verlorene Klicks.',
  'Spellings of the name, the main one first. Replaces the list.':
    'Schreibweisen des Namens, wichtigste zuerst. Ersetzt die Liste.',
  'strike: positions 4-10, page2: 11-20.': 'strike für Plätze 4 bis 10, page2 für Plätze 11 bis 20.',
  'Such as 2026-12. The current month if left out.': 'Etwa 2026-12. Ohne Angabe der aktuelle Monat.',
  'Targets without a spam score are left out.': 'Ziele ohne Spam-Wert entfallen.',
  'The brand to report on. The own one if left out.': 'Marke für den Bericht. Ohne Angabe deine eigene.',
  'The care list leaves the page out up to this day.':
    'Bis zu diesem Tag fehlt die Seite in der Pflegeliste.',
  'The code of the answer before, once the user agreed to exactly that.':
    'Code der vorherigen Antwort nach ausdrücklicher Zustimmung.',
  'The connected source if left out.': 'Ohne Angabe die verbundene Quelle.',
  'The country of the website if left out.': 'Ohne Angabe das Land der Website.',
  'The day to look at. Left out: the largest loss of the last 90 days.':
    'Tag der Untersuchung. Ohne Angabe der größte Verlust der letzten 90 Tage.',
  'The earlier day. The measured day before if left out.':
    'Früherer Tag. Ohne Angabe der vorherige Messtag.',
  'The newest measurement up to that day. Left out: the newest.':
    'Neueste Messung bis zu diesem Tag. Ohne Angabe die neueste.',
  'The newest page if left out.': 'Ohne Angabe die neueste Seite.',
  'The number of a check.': 'Nummer der Prüfung.',
  'The own domain or a competitor chosen with the measurement. Web results only.':
    'Eigene Domain oder ein bei der Messung gewählter Wettbewerber. Nur für Webtreffer.',
  'The period next to it. previous if left out.': 'Vergleichszeitraum. Ohne Angabe previous.',
  'The saved competitor to compare with. The newest if left out.':
    'Gespeicherter Wettbewerber für den Vergleich. Ohne Angabe der neueste.',
  'The slowest pages of this metric first. lcp if left out.':
    'Langsamste Seiten nach diesem Wert zuerst. Ohne Angabe lcp.',
  'The text at the top, written for the client.': 'Einleitung für den Kunden.',
  'The text itself, best as Markdown.': 'Der Text selbst, am besten als Markdown.',
  'The version the files were read at.': 'Stand, zu dem du die Dateien gelesen hast.',
  'The website itself if left out.': 'Ohne Angabe deine eigene Website.',
  'The worst score first if left out.': 'Ohne Angabe der schlechteste Wert zuerst.',
  'Title of the text.': 'Titel des Texts.',
  'Top folder such as /shop/. / for pages outside a folder.':
    'Oberster Ordner, etwa /shop/. Für Seiten außerhalb eines Ordners nutze /.',
  'Town or region of the search, left out for the country.':
    'Stadt oder Region der Suche. Ohne Angabe das Land.',
  'Town or region with its country, such as "Munich,Bavaria,Germany". The whole country if left out.':
    'Stadt oder Region mit Land, etwa Munich,Bavaria,Germany. Ohne Angabe das ganze Land.',
  'traffic and keywords if left out.': 'Ohne Angabe traffic und keywords.',
  'true adds one entry per day.': 'Mit true ein Eintrag pro Tag.',
  'true adds the headings of every page.': 'Mit true siehst du die Überschriften jeder Seite.',
  'true if left out.': 'Ohne Angabe true.',
  'true: only phrases with at least 5 percent more searches than a year before.':
    'Mit true nur Begriffe mit mindestens fünf Prozent mehr Suchen als im Vorjahr.',
  'true: only questions where no assistant names the brand.':
    'Mit true nur Fragen, bei denen kein Assistent die Marke nennt.',
  'true: only those a schedule measures.': 'Mit true nur Einträge, die ein Zeitplan misst.',
  'true: only watched questions, false: only the others.':
    'Mit true nur beobachtete Fragen, mit false nur die übrigen.',
  'Two letters, such as de.': 'Zwei Buchstaben, etwa de.',
  'Two letters, such as DE.': 'Zwei Buchstaben, etwa DE.',
  'Two letters, such as DE. The country of the website if left out.':
    'Zwei Buchstaben, etwa DE. Ohne Angabe das Land der Website.',
  'Two letters, such as de. The one of the website if left out.':
    'Zwei Buchstaben, etwa de. Ohne Angabe die Sprache der Website.',
  'Type, such as Product.': 'Art, etwa Product.',
  'Value to sort by, the worst first.': 'Wert für die Sortierung, schlechtester zuerst.',
  'What the evaluation is for, such as "Link prospects".':
    'Zweck der Auswertung, etwa mögliche Linkpartner.',
  'What the next one should know.': 'Was die nächste Person wissen sollte.',
  'What the page is, estimated from its address and markup.':
    'Art der Seite, geschätzt anhand von Adresse und Aufbau.',
  'What the questions are about, such as "hedge trimming".': 'Thema der Fragen, etwa Heckenschnitt.',
  'When the imported list was measured, see its history.':
    'Tag der Messung der importierten Liste aus dem Verlauf.',
  'Where people would read the answer: app (ChatGPT or Gemini app), search (Google) or api (the model itself). These are never added up. The one with the most answers if left out.':
    'app für ChatGPT oder Gemini, search für Google, api für das Modell selbst. Die Werte bleiben getrennt. Ohne Angabe die Quelle mit den meisten Antworten.',
  'Where the link stands on its page.': 'Stelle des Links auf seiner Seite.',
  'Whether an exception covers all pages of the rule.':
    'Ob eine Ausnahme alle Seiten der Regel abdeckt.',
  'Whether pages run their scripts: auto (samples), all or off.':
    'Skripte für Stichproben (auto), immer (all) oder nie (off) ausführen.',
  'Whether the brand is named.': 'Ob die Antwort die Marke nennt.',
  'Which keywords. All fields together narrow the choice. location null: the whole country. tracked false: only those measured without being watched, watched ones if left out.':
    'Alle Felder grenzen die Keywords ein. location null für das ganze Land, tracked false für nur einmal gemessene. Ohne Angabe die beobachteten Keywords.',
  'Which points count: all, the inner half around the centre or the outer half.':
    'Alle Punkte, die innere Hälfte um die Mitte oder die äußere Hälfte.',
  'Which table becomes a file.': 'Welche Tabelle du als Datei erhältst.',
  'Whole weeks up to the last day with data, because Bing counts by week. 1m if left out.':
    'Ganze Wochen bis zum letzten Tag mit Daten. Ohne Angabe 1m.',
  'Whom it is about: the client, a competitor or the industry.': 'Kunde, Wettbewerber oder Branche.',
  'Whom it is about.': 'Um wen es geht.',
  'Whose places: key of an entry in competitors, such as a domain. The own website or business if left out.':
    'Kennung aus competitors, etwa eine Domain. Ohne Angabe deine Website oder dein Betrieb.',
  'Why. Needed to turn a link suggestion down.': 'Grund für das Ablehnen eines Linkvorschlags.',
  'Window for new entries (3m) or unlinked page clicks (1m).':
    'Zeitraum für neue Einträge (3m) oder Klicks auf unverlinkte Seiten (1m).',
  'Window for new links and domains. Defaults to 3m.':
    'Zeitraum für neue Links und Domains. Ohne Angabe 3m.',
  'With part: next of the answer before.': 'Mit part gibst du next aus der letzten Antwort an.',
  'With promptId: every answer of every measurement.': 'Mit promptId jede Antwort jeder Messung.',
  'Words in address or title.': 'Wörter in Adresse oder Titel.',
  'Words in title, tags or text. Every word must occur, so use few.':
    'Wörter in Titel, Tags oder Text. Alle müssen vorkommen.',
  'Words of the subject.': 'Wörter des Themas.',
  'Words of the title.': 'Wörter des Titels.',
  'Written on this day or earlier.': 'An diesem Tag oder früher geschrieben.',
  'Your own words for a chapter, such as a summary, a recommendation or its heading.':
    'Eigener Text für ein Kapitel, etwa eine Empfehlung oder Überschrift.',
}

export function germanDescription(text: string): string {
  const home = "The website's own if left out."
  if (text.endsWith(home)) {
    const field = text.slice(0, -home.length).trim()
    return [field && germanDescription(field), 'Ohne Angabe gilt der Wert der Website.']
      .filter(Boolean)
      .join(' ')
  }
  if (text.startsWith('finished, failed, budget_low (80%'))
    return 'Für alle Pläne gelten finished, failed und budget_low (80 % verbraucht). Mit value gelten für Rankings rank_drop, top10_lost, target_changed und visibility_drop, für Backlinks links_lost und links_gained, für Audits errors_min und score_drop, für Search Console index_dropped, für KI-Antworten mentions_drop, voice_drop und citations_lost, für watch clicks_drop, visits_drop, measurement_stopped, local_found_drop, local_top3_drop und tasks_waiting.'
  const rows = /^Rows per page, (\d+) if left out\.$/.exec(text)
  if (rows) return 'Zeilen je Seite. Ohne Angabe ' + rows[1] + '.'
  const usual = /^(-?[\w]+) if left out\.$/.exec(text)
  return descriptions[text] ?? (usual ? 'Ohne Angabe ' + usual[1] + '.' : text)
}
