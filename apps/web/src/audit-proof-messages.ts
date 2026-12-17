export const auditProofMessages = {
  auOtherContent: ['Weitere Seiten mit gleichem Haupttext', 'Other pages with identical main text'],
  auProofContent: ['Haupttext', 'Main text'],
  auProofMatching: ['Gleiche Inhalte auf anderen Seiten', 'Matching content on other pages'],
  auProofLanguage: ['Zu prüfende Sprachverweise', 'Language links to review'],
  auProofAsset: ['Lokale Dateien im HTML', 'Local files declared in HTML'],
  auProofLimit: [
    'Bis zu vier lokale Beispiele mit Pfaden bis 160 Zeichen.',
    'Up to four local examples with paths of at most 160 characters.',
  ],
  auProofText: [
    'Ab {count, number} Wörtern vergleichen wir den bereinigten Haupttext einschließlich Satzzeichen. Abstände und Zeilenumbrüche werden vereinheitlicht.',
    'For pages with at least {count, number} words we compare extracted main text, including punctuation. Spaces and line breaks are normalized.',
  ],
  auProofInvalid: [
    'Fehler, Weiterleitung oder noindex am Ziel',
    'Error, redirect or noindex at destination',
  ],
  auProofOpen: ['Zielprüfung offen', 'Destination check pending'],
  auProofMissing: ['Rückverweis fehlt', 'Return link missing'],
  auProofUnknown: ['Ziel oder Rückverweis ungeprüft', 'Destination or return link not checked'],
  auProofAlt_missing: ['Alt-Attribut fehlt', 'Missing alt attribute'],
  auProofAlt_empty: ['Alt-Attribut leer', 'Empty alt attribute'],
  auProofAlt_present: ['Alt-Text vorhanden', 'Alt text present'],
  auProofStandard: ['Kein loading="lazy"', 'No loading="lazy"'],
  auProofStyle: ['Stylesheet', 'Stylesheet'],
  auProofScript: ['Skript', 'Script'],
  auProofSource: [
    'Die Angaben stammen aus dem HTML. Die Dateien wurden dafür nicht abgerufen. Ein Strich steht für eine fehlende oder nicht auswertbare Größenangabe.',
    'These details come from the HTML. No files were fetched for this check. A dash indicates a missing or unusable dimension.',
  ],
  auProofSourceMeasured: [
    'Bildmaße, Alt-Text und Ladeart stammen aus dem HTML. Der Statuscode stammt aus der HTTP-Antwort. Ein Strich steht für eine fehlende oder nicht auswertbare Größenangabe.',
    'Image dimensions, alt text and loading behavior come from the HTML. The status code comes from the HTTP response. A dash indicates a missing or unusable dimension.',
  ],
  auProofStatusCount: [
    'Status gemessen bei {measured, number} von {total, plural, one {# Beispiel} other {# Beispielen}} · {errors, plural, one {# Fehlerantwort} other {# Fehlerantworten}} (4xx/5xx)',
    'Status measured for {measured, number} of {total, plural, one {# example} other {# examples}} · {errors, plural, one {# error response} other {# error responses}} (4xx/5xx)',
  ],
  auProofStatusNone: [
    'Für die gezeigten Beispiele liegt keine verwertbare HTTP-Antwort vor.',
    'No usable HTTP response is available for the examples shown.',
  ],
  auProofPeer: ['Vergleichsseite', 'Compared page'],
  auProofReturnPeer: ['Sprachversion ohne Rückverweis', 'Language version without return link'],
  auProofAlternate: ['Sprachverweis', 'Language link'],
  auProofRedirectStart: ['Aufgerufene Adresse', 'Requested address'],
  auProofRedirects: ['Über Weiterleitungen erreicht', 'Reached through redirects'],
  auProofHops: [
    '{count, plural, one {# Weiterleitung} other {# Weiterleitungen}}',
    '{count, plural, one {# redirect} other {# redirects}}',
  ],
  auProofUnverified: [
    'Mindestens ein Sprachverweis zeigt auf eine andere Herkunft, liegt außerhalb der Auswahl oder wurde nicht abgerufen. Diese Ziele bleiben ungeprüft.',
    'At least one language link points to another origin, lies outside the selection or was not fetched. These targets remain unchecked.',
  ],
  auRefresh: ['Meta-Refresh', 'Meta refresh'],
  observedCanonicalTarget: [
    'Canonical-Ziel mit Fehler, Weiterleitung oder noindex',
    'Canonical target with error, redirect or noindex',
  ],
  observedInvalidAlternates: ['Ungültige Sprachziele', 'Invalid language targets'],
  observedMissingReturns: ['Sprachversionen ohne Rückverweis', 'Language versions without return link'],
  observedRedirectHops: ['Weiterleitungen in Folge', 'Consecutive redirects'],
  observedRefresh: ['Meta-Refresh im HTML', 'Meta refresh in HTML'],
  observedMainWords: ['Wörter im Hauptbereich', 'Words in the main area'],
  canonical_target: ['Ungültiges Canonical-Ziel', 'Invalid canonical target'],
  hreflang_target: ['Fehlerhafte hreflang-Ziele', 'Invalid hreflang targets'],
  hreflang_return: ['Fehlende hreflang-Rückverweise', 'Missing hreflang return links'],
  title_duplicate: ['Doppelter Seitentitel', 'Duplicate page title'],
  description_duplicate: ['Doppelte Meta-Beschreibung', 'Duplicate meta description'],
  heading_duplicate: ['Doppelte H1-Überschrift', 'Duplicate H1 heading'],
  content_duplicate: ['Identischer Haupttext', 'Identical main text'],
  redirect_chain: ['Weiterleitungskette', 'Redirect chain'],
  meta_refresh: ['Meta-Refresh', 'Meta refresh'],
  content_thin: ['Leerer oder kurzer Hauptinhalt', 'Empty or thin main content'],
  auWhy_canonical_target: [
    'Ein Canonical-Verweis auf eine fehlerhafte, weitergeleitete oder mit noindex markierte URL ist ein widersprüchliches Signal. Suchmaschinen ignorieren es oder indexieren die falsche Seite.',
    'A canonical link to a URL that fails, redirects or is marked noindex sends a conflicting signal. Search engines ignore it or index the wrong page.',
  ],
  auWhy_hreflang_target: [
    'Sprachversionen mit Fehler, Weiterleitung oder noindex werden nicht als Alternative ausgespielt.',
    'Language versions that fail, redirect or carry noindex are not served as alternates.',
  ],
  auWhy_hreflang_return: [
    'Ohne gegenseitigen Verweis können Suchmaschinen die Zuordnung der Sprachversionen verwerfen.',
    'Without a link in both directions, search engines can discard the pairing of language versions.',
  ],
  auWhy_title_duplicate: [
    'Gleiche Titel machen Seiten im Suchergebnis schwer unterscheidbar. Die Seiten konkurrieren um dieselben Suchanfragen.',
    'Identical titles make pages hard to tell apart in search results. The pages compete for the same queries.',
  ],
  auWhy_description_duplicate: [
    'Gleiche Beschreibungen liefern keinen eigenen Anreiz zum Klick auf die jeweilige Seite.',
    'Identical descriptions give searchers no specific reason to click on each page.',
  ],
  auWhy_heading_duplicate: [
    'Gleiche Hauptüberschriften erschweren die Zuordnung eines eigenen Themas zu jeder Seite.',
    'Identical main headings make it harder to assign a distinct topic to each page.',
  ],
  auWhy_content_duplicate: [
    'Bei identischem Haupttext wählt die Suchmaschine selbst eine Version. Die anderen Seiten erscheinen dann meist nicht.',
    'With identical main text, the search engine picks one version itself. The other pages then usually do not appear.',
  ],
  auWhy_redirect_chain: [
    'Jede weitere Weiterleitung verzögert den Aufruf und kostet Crawl-Budget. Bei langen Ketten brechen Suchmaschinen ab.',
    'Each extra redirect delays the request and uses crawl budget. Search engines give up on long chains.',
  ],
  auWhy_meta_refresh: [
    'Ein Meta-Refresh wird erst im Browser ausgeführt. Er ist langsamer als eine HTTP-Weiterleitung und wird von Suchmaschinen nicht verlässlich gewertet.',
    'A meta refresh runs only in the browser. It is slower than an HTTP redirect and search engines do not reliably honor it.',
  ],
  auWhy_content_thin: [
    'Eine Inhaltsseite ohne nennenswerten Text bietet Suchenden wenig und wird selten gut bewertet.',
    'A content page without substantial text offers searchers little and rarely ranks well.',
  ],
  auWhat_canonical_target: [
    'Der Canonical-Verweis zeigt auf eine URL dieser Prüfung, die mit einem HTTP-Fehler antwortet, weiterleitet oder noindex enthält. Nicht abgerufene oder externe Ziele bleiben ungeprüft und zählen nicht.',
    'The canonical link points to a URL in this run that returns an HTTP error, redirects or contains noindex. Targets that were not fetched or are external remain unchecked and do not count.',
  ],
  auWhat_hreflang_target: [
    'Mindestens ein hreflang-Verweis zeigt auf eine abgerufene URL mit HTTP-Fehler, Weiterleitung oder noindex. Nicht abgerufene oder externe Ziele bleiben ungeprüft.',
    'At least one hreflang link points to a fetched URL with an HTTP error, a redirect or noindex. Targets that were not fetched or are external remain unchecked.',
  ],
  auWhat_hreflang_return: [
    'Eine abgerufene Sprachversion nennt diese Seite nicht in ihren eigenen hreflang-Angaben. Gezählt werden nur Ziele, deren Angaben vollständig gelesen wurden.',
    'A fetched language version does not list this page in its own hreflang annotations. Only targets whose annotations were read completely are counted.',
  ],
  auWhat_title_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat denselben Titel. Seiten mit noindex oder einem Canonical-Verweis auf eine andere URL werden nicht verglichen.',
    'At least one other indexable page in this run has the same title. Pages with noindex or a canonical link to another URL are not compared.',
  ],
  auWhat_description_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat dieselbe Meta-Beschreibung. Seiten mit noindex oder einem Canonical-Verweis auf eine andere URL werden nicht verglichen.',
    'At least one other indexable page in this run has the same meta description. Pages with noindex or a canonical link to another URL are not compared.',
  ],
  auWhat_heading_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat dieselbe H1. Verglichen werden nur Seiten mit genau einer H1.',
    'At least one other indexable page in this run has the same H1. Only pages with exactly one H1 are compared.',
  ],
  auWhat_content_duplicate: [
    'Der bereinigte Haupttext stimmt mit mindestens einer weiteren indexierbaren Seite überein. Verglichen werden nur Seiten ab {minimum, number} Wörtern.',
    'The extracted main text matches at least one other indexable page. Only pages with at least {minimum, number} words are compared.',
  ],
  auWhat_redirect_chain: [
    'Mindestens eine intern aufgerufene Adresse erreichte diese Seite erst nach zwei oder mehr HTTP-Weiterleitungen.',
    'At least one internally requested address reached this page only after two or more HTTP redirects.',
  ],
  auWhat_meta_refresh: [
    'Das ausgelieferte HTML enthält ein meta-Element mit http-equiv="refresh".',
    'The delivered HTML contains a meta element with http-equiv="refresh".',
  ],
  auWhat_content_thin: [
    'Der ausgezeichnete Hauptbereich (main) dieser indexierbaren Seite enthält weniger als {count, number} Wörter. Seiten ohne main-Bereich und leere Bereiche, die ein Skript füllen könnte, werden nicht bewertet.',
    'The marked main area (main) of this indexable page contains fewer than {count, number} words. Pages without a main area and empty areas that a script could fill are not assessed.',
  ],
  fix_canonical_target: [
    'Setze den Canonical-Verweis auf die endgültige, direkt erreichbare und indexierbare URL oder auf die Seite selbst. Prüfe die Seite danach erneut.',
    'Point the canonical link to the final, directly reachable and indexable URL or to the page itself. Then check the page again.',
  ],
  fix_hreflang_target: [
    'Verweise in den hreflang-Angaben direkt auf die endgültigen, indexierbaren Sprachversionen. Prüfe die Seite danach erneut.',
    'Point the hreflang annotations directly to the final, indexable language versions. Then check the page again.',
  ],
  fix_hreflang_return: [
    'Ergänze auf der genannten Sprachversion einen hreflang-Verweis auf diese Seite. Prüfe danach erneut.',
    'Add an hreflang link to this page on the named language version. Then check again.',
  ],
  fix_title_duplicate: [
    'Formuliere für jede Seite einen eigenen Titel. Fasse echte Doppelungen zusammen oder verweise per Canonical auf die Hauptseite.',
    'Write a distinct title for each page. Merge true duplicates or point them to the main page with a canonical link.',
  ],
  fix_description_duplicate: [
    'Schreibe für jede Seite eine eigene Beschreibung, die ihren Inhalt zusammenfasst.',
    'Write a distinct description for each page that summarizes its content.',
  ],
  fix_heading_duplicate: [
    'Gib jeder Seite eine eigene H1, die ihr Thema benennt.',
    'Give each page its own H1 that names its topic.',
  ],
  fix_content_duplicate: [
    'Fasse die Seiten zusammen, leite eine Version weiter oder verweise per Canonical auf die Hauptseite. Alternativ ergänzt du eigenen Inhalt.',
    'Merge the pages, redirect one version or point to the main page with a canonical link. Alternatively add distinct content.',
  ],
  fix_redirect_chain: [
    'Leite die aufgerufene Adresse in einem Schritt auf diese Seite weiter und verlinke intern direkt das endgültige Ziel.',
    'Redirect the requested address to this page in a single step and link internally to the final destination.',
  ],
  fix_meta_refresh: [
    'Ersetze den Meta-Refresh durch eine serverseitige 301-Weiterleitung oder entferne ihn.',
    'Replace the meta refresh with a server-side 301 redirect or remove it.',
  ],
  fix_content_thin: [
    'Ergänze hilfreichen Inhalt im Hauptbereich, fasse die Seite mit einer passenden zusammen oder setze sie auf noindex, wenn sie nicht gefunden werden soll.',
    'Add helpful content to the main area, merge the page with a related one or set it to noindex if it should not be found.',
  ],
  // Rule set 5: titles, reasons, observations and next steps.
  title_long: ['Titel ist lang', 'Title is long'],
  title_short: ['Titel ist kurz', 'Title is short'],
  description_long: ['Meta-Beschreibung ist lang', 'Meta description is long'],
  description_short: ['Meta-Beschreibung ist kurz', 'Meta description is short'],
  title_heading_same: ['Titel und H1 sind identisch', 'Title and H1 are identical'],
  text_encoding: [
    'Fehlerhafte Zeichen in Titel oder Beschreibung',
    'Garbled characters in title or description',
  ],
  robots_nofollow: ['Seite verbietet das Folgen ihrer Links', 'Page blocks following its links'],
  canonical_missing: ['Canonical-Selbstverweis fehlt', 'Self-referencing canonical missing'],
  hreflang_invalid: ['Ungültige hreflang-Angaben', 'Invalid hreflang annotations'],
  hreflang_self: ['hreflang-Selbstverweis fehlt', 'hreflang self-reference missing'],
  sitemap_noindex: ['Sitemap-URL mit noindex', 'Sitemap URL with noindex'],
  sitemap_canonical: ['Nicht kanonische URL in der Sitemap', 'Non-canonical URL in the sitemap'],
  html_large: ['Großes HTML-Dokument', 'Large HTML document'],
  link_broken: ['Interne Links auf Fehlerseiten', 'Internal links to error pages'],
  link_redirect: ['Interne Links auf Weiterleitungen', 'Internal links to redirects'],
  link_noindex: ['Interne Links auf noindex-Seiten', 'Internal links to noindex pages'],
  link_canonical: ['Interne Links auf nicht kanonische URLs', 'Internal links to non-canonical URLs'],
  link_nofollow: ['Interne Links mit nofollow', 'Internal links with nofollow'],
  anchor_empty: ['Interne Links ohne Ankertext', 'Internal links without anchor text'],
  anchor_generic: ['Nichtssagender Ankertext', 'Generic anchor text'],
  anchor_conflict: [
    'Gleicher Ankertext für verschiedene Ziele',
    'Same anchor text for different targets',
  ],
  link_body_missing: ['Keine internen Links im Fließtext', 'No internal links in the body text'],
  links_orphan: ['Seite ohne eingehende interne Links', 'Page without incoming internal links'],
  links_weak: ['Schwach verlinkte Seite', 'Weakly linked page'],
  image_unsized: ['Bilder ohne feste Maße', 'Images without fixed dimensions'],
  mixed_content: ['Gemischte Inhalte über HTTP', 'Mixed content over HTTP'],
  form_insecure: ['Formular sendet über HTTP', 'Form submits over HTTP'],
  link_script: ['Links mit Skript-Adresse', 'Links with a script address'],
  structured_fields: [
    'Pflichtfelder strukturierter Daten fehlen',
    'Required structured data fields missing',
  ],
  structured_untyped: ['Strukturierte Daten ohne Typ', 'Structured data without type'],
  // Rule set 9: titles, reasons, observations and next steps.
  hsts_missing: ['HSTS fehlt', 'HSTS missing'],
  security_headers: ['Sicherheits-Header fehlen', 'Security headers missing'],
  response_slow: ['Langsame Serverantwort', 'Slow server response'],
  response_very_slow: ['Sehr langsame Serverantwort', 'Very slow server response'],
  viewport_missing: ['Viewport fehlt', 'Viewport missing'],
  sitemap_missing: ['Nicht in der Sitemap', 'Not in the sitemap'],
  links_dead_end: ['Keine Links auf andere Seiten', 'No links to other pages'],
  content_short: ['Wenig Text', 'Little text'],
  content_script_only: ['Text nur mit JavaScript', 'Text only with JavaScript'],
  // Rule set 10: titles, reasons, observations and next steps.
  external_link_broken: ['Defekter externer Link', 'Broken external link'],
  external_link_redirect: ['Externer Link leitet dauerhaft um', 'External link redirects permanently'],
  external_link_insecure: ['Externer Link über HTTP', 'External link over HTTP'],
  external_anchor_empty: ['Externer Link ohne Beschriftung', 'External link without a label'],
  link_environment: [
    'Link auf Entwicklungs- oder privaten Host',
    'Link to a development or private host',
  ],
  link_redirect_broken: ['Link auf defekte Weiterleitung', 'Link to a broken redirect'],
  link_self: ['Inhaltslink auf die Seite selbst', 'Content link to the page itself'],
  links_navigation_only: ['Nur über die Navigation verlinkt', 'Linked only from navigation'],
  depth_high: ['Viele Klicks von der Startseite', 'Many clicks from the homepage'],
  sitemap_redirect: ['Sitemap nennt eine umleitende URL', 'Sitemap lists a redirecting URL'],
  sitemap_error: ['Sitemap nennt fehlerhafte URLs', 'Sitemap lists URLs with errors'],
  sitemap_blocked: [
    'Sitemap nennt durch robots.txt gesperrte URLs',
    'Sitemap lists URLs blocked by robots.txt',
  ],
  sitemap_unreadable: ['Sitemap-Datei nicht lesbar', 'Sitemap file cannot be read'],
  hreflang_duplicate: ['Sprachcode mit mehreren URLs', 'Language code with several URLs'],
  hreflang_default: ['Sprachversionen ohne x-default', 'Language versions without x-default'],
  hreflang_canonical: [
    'Sprachversion zeigt auf eine kanonisierte Seite',
    'Language version points to a canonicalized page',
  ],
  dom_large: ['Sehr großes Dokument', 'Very large document'],
  rendered_content_delta: [
    'Hauptinhalt erst nach JavaScript',
    'Main content appears only after JavaScript',
  ],
  rendered_metadata_delta: [
    'JavaScript ändert Titel, Canonical oder Robots',
    'JavaScript changes title, canonical or robots',
  ],
  rendered_links_delta: [
    'Interne Links erst nach JavaScript',
    'Internal links appear only after JavaScript',
  ],
  render_script_error: ['Skriptfehler beim Rendern', 'Script errors while rendering'],
  render_resource_blocked: ['robots.txt sperrt nötige Skripte', 'robots.txt blocks required scripts'],
  http_redirect_missing: [
    'HTTP-Adresse ohne Umleitung auf HTTPS',
    'HTTP address without redirect to HTTPS',
  ],
  http_redirect_temporary: [
    'Nur vorübergehende Umleitung auf HTTPS',
    'Only a temporary redirect to HTTPS',
  ],
  link_http_internal: ['Interne Links über HTTP', 'Internal links over HTTP'],
  device_content_delta: ['Mobilfassung zeigt weniger Inhalt', 'Mobile version shows less content'],
  device_metadata_delta: [
    'Metadaten mobil und Desktop verschieden',
    'Metadata differs on mobile and desktop',
  ],
  device_structured_missing: ['Strukturierte Daten fehlen mobil', 'Structured data missing on mobile'],
  device_links_missing: ['Interne Links fehlen mobil', 'Internal links missing on mobile'],
  mobile_alternate_invalid: [
    'Mobile Adresse ohne Verweis',
    'Separate mobile address without annotation',
  ],
  viewport_fixed: ['Viewport ohne Gerätebreite', 'Viewport without device width'],
  auWhy_title_long: [
    'Lange Titel werden im Suchergebnis oft gekürzt. Wichtige Begriffe am Ende gehen dann verloren.',
    'Long titles are often cut in search results. Important terms at the end are then lost.',
  ],
  auWhy_title_short: [
    'Ein sehr kurzer Titel beschreibt die Seite kaum und nutzt den Platz im Suchergebnis nicht.',
    'A very short title barely describes the page and wastes space in search results.',
  ],
  auWhy_description_long: [
    'Lange Beschreibungen werden meist gekürzt. Die Kernaussage sollte vorne stehen.',
    'Long descriptions are usually cut. The key message should come first.',
  ],
  auWhy_description_short: [
    'Eine sehr kurze Beschreibung gibt Suchenden wenig Anlass zum Klick. Suchmaschinen ersetzen sie oft.',
    'A very short description gives searchers little reason to click. Search engines often replace it.',
  ],
  auWhy_title_heading_same: [
    'Das ist zulässig. Ein eigener Titel kann im Suchergebnis aber zusätzlichen Kontext bieten.',
    'This is valid. A distinct title can still add context in search results.',
  ],
  auWhy_text_encoding: [
    'Fehlerhafte Zeichen erscheinen so im Suchergebnis und wirken unseriös.',
    'Garbled characters appear as such in search results and look untrustworthy.',
  ],
  auWhy_robots_nofollow: [
    'Suchmaschinen folgen den Links dieser Seite nicht. Verlinkte Seiten werden schlechter gefunden.',
    'Search engines do not follow the links on this page. Linked pages are found less easily.',
  ],
  auWhy_canonical_missing: [
    'Ohne Canonical wählt die Suchmaschine bei Varianten mit Parametern oder Schreibweisen selbst die Haupt-URL.',
    'Without a canonical, the search engine picks the main URL itself when variants with parameters or spellings exist.',
  ],
  auWhy_hreflang_invalid: [
    'Ungültige Sprach- oder Ländercodes und fehlerhafte Adressen werden ignoriert.',
    'Invalid language or region codes and broken addresses are ignored.',
  ],
  auWhy_hreflang_self: [
    'Jede Sprachversion sollte sich selbst in ihren hreflang-Angaben nennen. Sonst kann die Zuordnung scheitern.',
    'Each language version should list itself in its hreflang annotations. Otherwise the pairing can fail.',
  ],
  auWhy_sitemap_noindex: [
    'Die Sitemap meldet die Seite zur Indexierung, die Seite selbst verbietet sie. Das widersprüchliche Signal kostet Crawl-Budget.',
    'The sitemap submits the page for indexing while the page forbids it. The conflicting signal wastes crawl budget.',
  ],
  auWhy_sitemap_canonical: [
    'Eine Sitemap sollte nur kanonische URLs enthalten. Andere Einträge senden widersprüchliche Signale.',
    'A sitemap should list canonical URLs only. Other entries send conflicting signals.',
  ],
  auWhy_html_large: [
    'Großes HTML verlängert Ladezeit und Verarbeitung. Suchmaschinen lesen sehr große Dokumente nur teilweise.',
    'Large HTML increases load and processing time. Search engines read very large documents only partly.',
  ],
  auWhy_link_broken: [
    'Links auf Fehlerseiten führen Besucher ins Leere und verschwenden Crawl-Budget.',
    'Links to error pages lead visitors nowhere and waste crawl budget.',
  ],
  auWhy_link_redirect: [
    'Jeder Umweg über eine Weiterleitung verzögert den Aufruf und schwächt das interne Signal.',
    'Each detour through a redirect delays the request and weakens the internal signal.',
  ],
  auWhy_link_noindex: [
    'Interne Links auf noindex-Seiten lenken Besucher und Crawler auf Seiten, die nicht gefunden werden sollen.',
    'Internal links to noindex pages send visitors and crawlers to pages that should not be found.',
  ],
  auWhy_link_canonical: [
    'Links auf Varianten statt auf die kanonische URL senden widersprüchliche Signale.',
    'Links to variants instead of the canonical URL send conflicting signals.',
  ],
  auWhy_link_nofollow: [
    'Mit nofollow geben interne Links kein Signal an die verlinkte Seite weiter.',
    'With nofollow, internal links pass no signal to the linked page.',
  ],
  auWhy_anchor_empty: [
    'Ohne Text oder Bezeichnung wissen weder Besucher noch Suchmaschinen, wohin der Link führt.',
    'Without text or a label, neither visitors nor search engines know where the link leads.',
  ],
  auWhy_anchor_generic: [
    'Texte wie „mehr“ oder „hier“ beschreiben das Ziel nicht. Ein sprechender Ankertext hilft Besuchern und Suchmaschinen.',
    'Text such as "more" or "here" does not describe the target. Descriptive anchor text helps visitors and search engines.',
  ],
  auWhy_anchor_conflict: [
    'Derselbe Ankertext für verschiedene Ziele macht unklar, welche Seite zum Thema gehört.',
    'The same anchor text for different targets makes it unclear which page covers the topic.',
  ],
  auWhy_link_body_missing: [
    'Links aus dem Fließtext zeigen thematische Zusammenhänge und werden stärker gewichtet als Menülinks.',
    'Links from body text show topical relations and carry more weight than menu links.',
  ],
  auWhy_links_orphan: [
    'Eine Seite ohne interne Links wird kaum gefunden und erhält kein internes Signal.',
    'A page without internal links is hardly found and receives no internal signal.',
  ],
  auWhy_links_weak: [
    'Mit nur einer verlinkenden Seite hängt die Auffindbarkeit an einem einzigen Link.',
    'With only one linking page, discoverability depends on a single link.',
  ],
  auWhy_image_unsized: [
    'Ohne Breite und Höhe verschiebt sich das Layout beim Laden. Das verschlechtert den CLS-Wert.',
    'Without width and height the layout shifts while loading. This worsens CLS.',
  ],
  auWhy_mixed_content: [
    'Browser blockieren oder warnen bei HTTP-Dateien auf HTTPS-Seiten. Inhalte fehlen oder die Seite gilt als unsicher.',
    'Browsers block or warn about HTTP files on HTTPS pages. Content goes missing or the page is marked insecure.',
  ],
  auWhy_form_insecure: [
    'Eingaben werden unverschlüsselt übertragen. Browser warnen vor dem Absenden.',
    'Input is sent unencrypted. Browsers warn before submitting.',
  ],
  auWhy_link_script: [
    'Solche Links sind für Suchmaschinen keine Links und funktionieren ohne Skript nicht.',
    'Such links are not links for search engines and do not work without scripts.',
  ],
  auWhy_structured_fields: [
    'Ohne Pflichtfelder kommt die Seite für erweiterte Suchergebnisse nicht in Frage.',
    'Without required fields the page is not eligible for rich results.',
  ],
  auWhy_structured_untyped: [
    'Ein Block ohne @type wird von Suchmaschinen nicht zugeordnet und bleibt wirkungslos.',
    'A block without @type cannot be assigned by search engines and has no effect.',
  ],
  auWhy_hsts_missing: [
    'Ohne HSTS kann der erste Aufruf über http:// laufen und unterwegs abgefangen oder umgeleitet werden.',
    'Without HSTS the first visit can go over http:// and be intercepted or redirected on the way.',
  ],
  auWhy_security_headers: [
    'Ohne diese Header ist die Seite leichter für Clickjacking und eingeschleuste Skripte angreifbar und gibt ihre volle Adresse an fremde Seiten weiter.',
    'Without these headers the page is more exposed to clickjacking and injected scripts and passes its full address to other sites.',
  ],
  auWhy_response_slow: [
    'Die Wartezeit bis zum ersten Byte verzögert jeden weiteren Ladeschritt und damit den LCP-Wert.',
    'The wait for the first byte delays every later loading step and with it LCP.',
  ],
  auWhy_response_very_slow: [
    'Mit dieser Wartezeit ist ein guter LCP-Wert kaum erreichbar. Suchmaschinen crawlen langsame Websites außerdem seltener.',
    'With this wait a good LCP is hardly reachable. Search engines also crawl slow sites less often.',
  ],
  auWhy_viewport_missing: [
    'Ohne Viewport zeigen Smartphones die Desktop-Breite verkleinert an. Die Seite gilt dann nicht als mobilfreundlich.',
    'Without a viewport, phones show the desktop width scaled down. The page then does not count as mobile friendly.',
  ],
  auWhy_sitemap_missing: [
    'Die Sitemap zeigt Suchmaschinen, welche Seiten zählen. Eine fehlende indexierbare Seite wird später oder gar nicht gefunden.',
    'The sitemap tells search engines which pages matter. A missing indexable page is found later or not at all.',
  ],
  auWhy_links_dead_end: [
    'Die Seite ist eine Sackgasse. Besucher und Crawler kommen von hier nicht weiter und die Seite gibt kein internes Signal weiter.',
    'The page is a dead end. Visitors and crawlers cannot continue from here and the page passes on no internal signal.',
  ],
  auWhy_content_short: [
    'Wenig Text beantwortet die Suchanfrage oft nur teilweise. Ausführlichere Seiten haben dann einen Vorsprung.',
    'Little text often answers the query only in part. More thorough pages then have the edge.',
  ],
  auWhy_content_script_only: [
    'Suchmaschinen führen JavaScript verzögert und nicht immer aus. Bis dahin sehen sie eine Seite ohne Text.',
    'Search engines run JavaScript late and not always. Until then they see a page without text.',
  ],
  auWhy_external_link_broken: [
    'Ein Link ins Leere enttäuscht Besucher und lässt die Seite ungepflegt wirken. Suchmaschinen werten das als schwaches Qualitätssignal.',
    'A link to nowhere disappoints visitors and makes the page look neglected. Search engines read it as a weak quality signal.',
  ],
  auWhy_external_link_redirect: [
    'Jede Umleitung kostet Ladezeit. Eine dauerhafte Umleitung zeigt, dass die verlinkte Adresse veraltet ist.',
    'Every redirect costs load time. A permanent redirect shows that the linked address is outdated.',
  ],
  auWhy_external_link_insecure: [
    'Ein Wechsel von HTTPS auf HTTP warnt Besucher im Browser und gibt die Verbindung ungeschützt weiter.',
    'A switch from HTTPS to HTTP warns visitors in the browser and hands the visit on unprotected.',
  ],
  auWhy_external_anchor_empty: [
    'Ohne Text oder Label wissen Besucher mit Screenreader und Suchmaschinen nicht, wohin der Link führt.',
    'Without text or a label, screen reader users and search engines cannot tell where the link leads.',
  ],
  auWhy_link_environment: [
    'Besucher erreichen localhost, Staging-Systeme und private Adressen nicht. Der Link verrät außerdem interne Systeme.',
    'Visitors cannot reach localhost, staging systems or private addresses. The link also reveals internal systems.',
  ],
  auWhy_link_redirect_broken: [
    'Eine Schleife oder eine Weiterleitung ohne Ziel endet für Besucher und Crawler ohne Seite.',
    'A loop or a redirect without a target ends without a page for visitors and crawlers.',
  ],
  auWhy_link_self: [
    'Ein Link im Text auf dieselbe Seite bringt Besucher nicht weiter und verbraucht einen Platz für einen hilfreichen Link.',
    'A link in the text to the same page takes visitors nowhere and uses a spot for a helpful link.',
  ],
  auWhy_links_navigation_only: [
    'Links aus dem Text geben Suchmaschinen Zusammenhang und Gewicht. Menü- und Footerlinks allein tragen wenig über das Thema.',
    'Links from the text give search engines context and weight. Menu and footer links alone say little about the topic.',
  ],
  auWhy_depth_high: [
    'Tief liegende Seiten werden seltener gecrawlt und bekommen weniger internes Gewicht. Besucher finden sie schwer.',
    'Deep pages are crawled less often and get less internal weight. Visitors find them hard to reach.',
  ],
  auWhy_sitemap_redirect: [
    'Eine Sitemap soll nur endgültige URLs nennen. Umleitende Einträge verschwenden Crawlbudget und schwächen das Signal der Sitemap.',
    'A sitemap should list only final URLs. Redirecting entries waste crawl budget and weaken the sitemap signal.',
  ],
  auWhy_sitemap_error: [
    'Fehlerhafte Einträge zeigen Suchmaschinen eine ungepflegte Sitemap. Sie vertrauen ihr dann weniger.',
    'Faulty entries show search engines a neglected sitemap. They then trust it less.',
  ],
  auWhy_sitemap_blocked: [
    'Die Sitemap bittet um das Crawlen, robots.txt verbietet es. Suchmaschinen erhalten widersprüchliche Signale.',
    'The sitemap asks for crawling and robots.txt forbids it. Search engines get conflicting signals.',
  ],
  auWhy_sitemap_unreadable: [
    'Eine unlesbare Sitemap meldet ihre Seiten nicht. Neue Inhalte werden später gefunden.',
    'An unreadable sitemap reports none of its pages. New content is found later.',
  ],
  auWhy_hreflang_duplicate: [
    'Nennt ein Sprachcode zwei Ziele, wissen Suchmaschinen nicht, welche Version sie zeigen sollen, und ignorieren die Angaben oft.',
    'If a language code names two targets, search engines cannot tell which version to show and often ignore the annotations.',
  ],
  auWhy_hreflang_default: [
    'x-default nennt die Seite für alle übrigen Sprachen. Ohne sie wählt die Suchmaschine selbst.',
    'x-default names the page for every other language. Without it the search engine picks one itself.',
  ],
  auWhy_hreflang_canonical: [
    'hreflang und Canonical widersprechen sich. Suchmaschinen verwerfen dann oft die Sprachzuordnung.',
    'hreflang and canonical contradict each other. Search engines then often drop the language mapping.',
  ],
  auWhy_dom_large: [
    'Viele Elemente verlangsamen Aufbau und Interaktion im Browser, besonders auf Smartphones.',
    'Many elements slow down rendering and interaction in the browser, especially on phones.',
  ],
  auWhy_rendered_content_delta: [
    'Suchmaschinen rendern JavaScript erst später und nicht immer. KI-Crawler lesen meist nur das HTML. Text, der erst im Browser entsteht, wird dann spät oder gar nicht gefunden.',
    'Search engines render JavaScript later and not always. AI crawlers mostly read only the HTML. Text created in the browser is then found late or not at all.',
  ],
  auWhy_rendered_metadata_delta: [
    'Suchmaschinen lesen Titel, Canonical und Robots zuerst im HTML. Ändert ein Skript sie, wirken widersprüchliche Signale. Ein noindex im HTML kann das Rendern sogar ganz verhindern.',
    'Search engines read title, canonical and robots in the HTML first. When a script changes them, the signals contradict each other. A noindex in the HTML can even prevent rendering.',
  ],
  auWhy_rendered_links_delta: [
    'Links, die erst ein Skript erzeugt, entdecken Crawler später oder nicht. Seiten dahinter werden dann langsamer gefunden und erhalten weniger interne Stärke.',
    'Crawlers discover links created by scripts later or not at all. Pages behind them are found more slowly and receive less internal strength.',
  ],
  auWhy_render_script_error: [
    'Ein Fehler beim Rendern kann Inhalte, Links oder Metadaten unvollständig lassen. Suchmaschinen sehen dann eine andere Seite als Besucher.',
    'An error while rendering can leave content, links or metadata incomplete. Search engines then see a different page than visitors.',
  ],
  auWhy_render_resource_blocked: [
    'Suchmaschinen halten sich auch beim Rendern an robots.txt. Gesperrte Skripte fehlen ihnen, und die Seite kann für sie leer oder kaputt aussehen.',
    'Search engines follow robots.txt while rendering too. Blocked scripts are missing for them, and the page can look empty or broken.',
  ],
  auWhy_http_redirect_missing: [
    'Alte Links und Lesezeichen führen weiter auf die HTTP-Adresse. Ohne Umleitung bleiben zwei Fassungen erreichbar, Signale teilen sich auf und Besucher landen ungeschützt.',
    'Old links and bookmarks still lead to the HTTP address. Without a redirect two versions stay reachable, signals split and visitors land unprotected.',
  ],
  auWhy_http_redirect_temporary: [
    'Eine vorübergehende Umleitung sagt Suchmaschinen, dass die HTTP-Adresse zurückkommt. Sie behalten sie dann länger im Index als nötig.',
    'A temporary redirect tells search engines that the HTTP address will return. They then keep it in the index longer than needed.',
  ],
  auWhy_device_content_delta: [
    'Google bewertet die Mobilfassung. Text, der nur am Desktop steht, zählt für das Ranking nicht.',
    'Google ranks the mobile version. Text shown only on desktop does not count for ranking.',
  ],
  auWhy_device_metadata_delta: [
    'Google liest Titel, robots und canonical der Mobilfassung. Abweichende Werte am Desktop täuschen über das, was im Index landet.',
    'Google reads title, robots and canonical of the mobile version. Different desktop values hide what ends up in the index.',
  ],
  auWhy_device_structured_missing: [
    'Google liest strukturierte Daten nur aus der Mobilfassung. Fehlen sie dort, entfallen Rich Results.',
    'Google reads structured data from the mobile version only. Missing there, rich results are lost.',
  ],
  auWhy_device_links_missing: [
    'Google folgt den Links der Mobilfassung. Seiten, die nur am Desktop verlinkt sind, werden schwächer gefunden und gewichtet.',
    'Google follows the links of the mobile version. Pages linked only on desktop are found and weighted less.',
  ],
  auWhy_mobile_alternate_invalid: [
    'Ohne gegenseitige Verweise erkennt Google mobile und Desktopadresse nicht als dieselbe Seite. Signale teilen sich auf.',
    'Without mutual annotations Google does not see the mobile and desktop address as one page. Signals split.',
  ],
  auWhy_viewport_fixed: [
    'Ohne width=device-width zeigt das Smartphone die Desktopansicht verkleinert. Texte werden zu klein und Ziele schwer tippbar.',
    'Without width=device-width phones show the desktop layout scaled down. Text gets too small and targets hard to tap.',
  ],
  auWhy_link_http_internal: [
    'Jeder Klick auf einen HTTP-Link kostet eine Umleitung, und Crawler folgen erst der alten Adresse. Ohne Umleitung landen Besucher auf der unsicheren Fassung.',
    'Every click on an HTTP link costs a redirect, and crawlers follow the old address first. Without a redirect visitors land on the insecure version.',
  ],
  auWhat_title_long: [
    'Der Seitentitel hat mehr als {titleMax, number} Zeichen. Die Zeichenzahl allein beweist keine Kürzung.',
    'The page title has more than {titleMax, number} characters. Character count alone does not prove truncation.',
  ],
  auWhat_title_short: [
    'Der Seitentitel hat weniger als {titleMin, number} Zeichen.',
    'The page title has fewer than {titleMin, number} characters.',
  ],
  auWhat_description_long: [
    'Die Meta-Beschreibung hat mehr als {descriptionMax, number} Zeichen.',
    'The meta description has more than {descriptionMax, number} characters.',
  ],
  auWhat_description_short: [
    'Die Meta-Beschreibung hat weniger als {descriptionMin, number} Zeichen.',
    'The meta description has fewer than {descriptionMin, number} characters.',
  ],
  auWhat_title_heading_same: [
    'Titel und einzige H1 stimmen nach Vereinheitlichung von Groß- und Kleinschreibung und Leerraum überein.',
    'Title and the only H1 match after folding case and whitespace.',
  ],
  auWhat_text_encoding: [
    'Titel oder Meta-Beschreibung enthalten ein Ersatzzeichen oder typische Zeichenfolgen falsch gelesener UTF-8-Texte.',
    'Title or meta description contain a replacement character or typical sequences of misread UTF-8 text.',
  ],
  auWhat_robots_nofollow: [
    'Das Meta-Robots-Element oder der X-Robots-Tag-Header enthält nofollow oder none.',
    'The robots meta element or the X-Robots-Tag header contains nofollow or none.',
  ],
  auWhat_canonical_missing: [
    'Die indexierbare Seite enthält keinen Canonical-Verweis.',
    'The indexable page contains no canonical link.',
  ],
  auWhat_hreflang_invalid: [
    'Mindestens eine hreflang-Angabe hat einen ungültigen Sprachcode oder keine gültige Adresse.',
    'At least one hreflang annotation has an invalid language code or no valid address.',
  ],
  auWhat_hreflang_self: [
    'Die Seite nennt Sprachversionen, aber keinen hreflang-Verweis auf sich selbst.',
    'The page lists language versions but no hreflang link to itself.',
  ],
  auWhat_sitemap_noindex: [
    'Die Seite wurde über die Sitemap gefunden und trägt noindex. Seiten, die auch verlinkt waren, werden hier nicht erkannt.',
    'The page was found through the sitemap and carries noindex. Pages that were also linked are not detected here.',
  ],
  auWhat_sitemap_canonical: [
    'Die Seite wurde über die Sitemap gefunden und verweist per Canonical auf eine andere URL.',
    'The page was found through the sitemap and points to another URL with its canonical.',
  ],
  auWhat_html_large: [
    'Das ausgelieferte HTML ist mindestens {bytes, number} Bytes groß.',
    'The delivered HTML is at least {bytes, number} bytes.',
  ],
  auWhat_link_broken: [
    'Die Seite verlinkt Adressen dieser Prüfung, die mit einem HTTP-Fehler antworteten.',
    'The page links to addresses in this run that returned an HTTP error.',
  ],
  auWhat_link_redirect: [
    'Die Seite verlinkt Adressen dieser Prüfung, die weiterleiten.',
    'The page links to addresses in this run that redirect.',
  ],
  auWhat_link_noindex: [
    'Die Seite verlinkt geprüfte Seiten mit noindex.',
    'The page links to checked pages with noindex.',
  ],
  auWhat_link_canonical: [
    'Die Seite verlinkt geprüfte Seiten, deren Canonical auf eine andere URL zeigt.',
    'The page links to checked pages whose canonical points to another URL.',
  ],
  auWhat_link_nofollow: [
    'Mindestens ein interner Link trägt rel="nofollow".',
    'At least one internal link carries rel="nofollow".',
  ],
  auWhat_anchor_empty: [
    'Mindestens ein interner Link hat weder Text noch Bildtext, aria-label oder title.',
    'At least one internal link has no text, image text, aria-label or title.',
  ],
  auWhat_anchor_generic: [
    'Mindestens ein interner Link lautet nur „mehr“, „hier“, „weiter“ oder ähnlich.',
    'At least one internal link reads only "more", "here", "continue" or similar.',
  ],
  auWhat_anchor_conflict: [
    'Im Inhaltsbereich führt derselbe Ankertext zu mindestens zwei verschiedenen Zielen dieser Seite.',
    'In the content area, the same anchor text leads to at least two different targets on this page.',
  ],
  auWhat_link_body_missing: [
    'Die indexierbare Seite mit mindestens {minimum, number} Wörtern hat keinen internen Link außerhalb von Navigation, Kopf- und Fußzeile.',
    'The indexable page with at least {minimum, number} words has no internal link outside navigation, header and footer.',
  ],
  auWhat_links_orphan: [
    'Keine andere geprüfte Seite verlinkt diese indexierbare Seite. Gilt nur, wenn alle Linklisten vollständig erfasst wurden.',
    'No other checked page links to this indexable page. Applies only when every link list was captured completely.',
  ],
  auWhat_links_weak: [
    'Nur eine andere geprüfte Seite verlinkt diese indexierbare Seite.',
    'Only one other checked page links to this indexable page.',
  ],
  auWhat_image_unsized: [
    'Mindestens ein Bild hat keine gültige Breite und Höhe im HTML.',
    'At least one image has no valid width and height in the HTML.',
  ],
  auWhat_mixed_content: [
    'Die HTTPS-Seite bindet Bilder, Skripte, Stylesheets oder Medien über http:// ein.',
    'The HTTPS page embeds images, scripts, stylesheets or media over http://.',
  ],
  auWhat_form_insecure: [
    'Die HTTPS-Seite enthält ein Formular mit einer http://-Zieladresse.',
    'The HTTPS page contains a form with an http:// target.',
  ],
  auWhat_link_script: [
    'Mindestens ein Link nutzt eine javascript:-, vbscript:- oder data:-Adresse.',
    'At least one link uses a javascript:, vbscript: or data: address.',
  ],
  auWhat_structured_fields: [
    'Ein unterstütztes Profil (etwa Produkt, Brotkrumen oder Veranstaltung) nennt nicht alle Pflichtfelder.',
    'A supported profile (such as product, breadcrumb or event) lacks required fields.',
  ],
  auWhat_structured_untyped: [
    'Mindestens ein JSON-LD-Block hat keinen @type.',
    'At least one JSON-LD block has no @type.',
  ],
  auWhat_hsts_missing: [
    'Die Antwort enthält keinen Strict-Transport-Security-Header.',
    'The answer contains no Strict-Transport-Security header.',
  ],
  auWhat_security_headers: [
    'Mindestens einer fehlt: Content-Security-Policy, X-Frame-Options oder frame-ancestors, X-Content-Type-Options, Referrer-Policy.',
    'At least one is missing: Content-Security-Policy, X-Frame-Options or frame-ancestors, X-Content-Type-Options, Referrer-Policy.',
  ],
  auWhat_response_slow: [
    'Das erste Byte der HTML-Antwort kam nach mehr als {slowMs, number} ms.',
    'The first byte of the HTML answer arrived after more than {slowMs, number} ms.',
  ],
  auWhat_response_very_slow: [
    'Das erste Byte der HTML-Antwort kam nach mehr als {verySlowMs, number} ms.',
    'The first byte of the HTML answer arrived after more than {verySlowMs, number} ms.',
  ],
  auWhat_viewport_missing: [
    'Das HTML enthält kein Meta-Tag viewport.',
    'The HTML contains no viewport meta tag.',
  ],
  auWhat_sitemap_missing: [
    'Die indexierbare Seite steht in keiner gelesenen XML-Sitemap.',
    'The indexable page is not listed in any XML sitemap read.',
  ],
  auWhat_links_dead_end: [
    'Die indexierbare Seite enthält keinen Link auf eine andere interne Seite.',
    'The indexable page contains no link to another internal page.',
  ],
  auWhat_content_short: [
    'Der Hauptbereich der indexierbaren Seite hat weniger als {shortWords, number} Wörter.',
    'The main area of the indexable page has fewer than {shortWords, number} words.',
  ],
  auWhat_content_script_only: [
    'Das gelieferte HTML hat keinen Text im Hauptbereich, aber Skripte. Der Text entsteht erst im Browser.',
    'The delivered HTML has no text in the main area but has scripts. The text only appears in the browser.',
  ],
  auWhat_external_link_broken: [
    'Mindestens ein externes Linkziel antwortete mit einem Fehlerstatus oder hat keine öffentliche Adresse. Bot-Schutz und Ratenbegrenzung zählen nicht als Fehler.',
    'At least one external link target answered with an error status or has no public address. Bot protection and rate limits do not count as errors.',
  ],
  auWhat_external_link_redirect: [
    'Mindestens ein externes Linkziel antwortete mit 301 oder 308.',
    'At least one external link target answered with 301 or 308.',
  ],
  auWhat_external_link_insecure: [
    'Die HTTPS-Seite verlinkt mindestens ein Ziel mit einer http://-Adresse.',
    'The HTTPS page links at least one target with an http:// address.',
  ],
  auWhat_external_anchor_empty: [
    'Mindestens ein Link auf eine andere Website hat weder Text noch aria-label, aria-labelledby oder title.',
    'At least one link to another website has no text and no aria-label, aria-labelledby or title.',
  ],
  auWhat_link_environment: [
    'Die Seite verlinkt localhost, eine private IP-Adresse, eine interne Endung oder eine Staging-Subdomain der Website. Solche Ziele werden nie abgerufen.',
    'The page links localhost, a private IP address, an internal suffix or a staging subdomain of the website. Such targets are never requested.',
  ],
  auWhat_link_redirect_broken: [
    'Mindestens ein interner Link führt auf eine Weiterleitung, die sich im Kreis dreht, mehr als fünf Sprünge braucht, kein Ziel nennt oder die Website verlässt.',
    'At least one internal link leads to a redirect that loops, needs more than five hops, names no target or leaves the website.',
  ],
  auWhat_link_self: [
    'Der Hauptinhalt verlinkt die eigene URL.',
    'The main content links the page’s own URL.',
  ],
  auWhat_links_navigation_only: [
    'Alle gemessenen internen Links auf diese indexierbare Seite stehen in Navigation, Header oder Footer.',
    'Every measured internal link to this indexable page sits in navigation, header or footer.',
  ],
  auWhat_depth_high: [
    'Die indexierbare Seite ist über Links erst nach {clicks, number} oder mehr Klicks von der Startseite erreichbar.',
    'The indexable page is reached by links only after {clicks, number} or more clicks from the homepage.',
  ],
  auWhat_sitemap_redirect: [
    'Mindestens eine URL aus der Sitemap leitet auf diese Seite weiter.',
    'At least one URL from the sitemap redirects to this page.',
  ],
  auWhat_sitemap_error: [
    'URLs aus der Sitemap antworteten mit einem Fehlerstatus oder waren nicht erreichbar. Der Befund steht auf der Startseite.',
    'URLs from the sitemap answered with an error status or could not be reached. The finding sits on the homepage.',
  ],
  auWhat_sitemap_blocked: [
    'URLs aus der Sitemap sind durch robots.txt gesperrt. Der Befund steht auf der Startseite.',
    'URLs from the sitemap are blocked by robots.txt. The finding sits on the homepage.',
  ],
  auWhat_sitemap_unreadable: [
    'Eine in robots.txt oder einem Sitemap-Index genannte Datei oder /sitemap.xml antwortete, ist aber kein gültiges Sitemap-XML. Der Befund steht auf der Startseite.',
    'A file named in robots.txt or a sitemap index, or /sitemap.xml, answered but is not valid sitemap XML. The finding sits on the homepage.',
  ],
  auWhat_hreflang_duplicate: [
    'Mindestens ein hreflang-Code verweist auf zwei oder mehr unterschiedliche URLs.',
    'At least one hreflang code points to two or more different URLs.',
  ],
  auWhat_hreflang_default: [
    'Die Seite nennt mindestens zwei Sprachversionen, aber keine x-default-Angabe.',
    'The page names at least two language versions but no x-default annotation.',
  ],
  auWhat_hreflang_canonical: [
    'Mindestens eine gemessene Sprachversion setzt ein Canonical auf eine andere URL.',
    'At least one measured language version sets a canonical to another URL.',
  ],
  auWhat_dom_large: [
    'Das HTML enthält mehr als {elements, number} Elemente.',
    'The HTML contains more than {elements, number} elements.',
  ],
  auWhat_rendered_content_delta: [
    'Nach dem Rendern zeigt die Seite deutlich mehr Text oder erst dann eine H1 als im HTML der Serverantwort.',
    'After rendering, the page shows clearly more text, or only then an H1, than the HTML of the server response.',
  ],
  auWhat_rendered_metadata_delta: [
    'Titel, Canonical oder Robots-Angabe unterscheiden sich zwischen HTML und gerenderter Seite, oder ein Skript leitet weiter.',
    'Title, canonical or robots directive differ between the HTML and the rendered page, or a script redirects.',
  ],
  auWhat_rendered_links_delta: [
    'Die gerenderte Seite enthält interne Links, die im HTML der Serverantwort fehlen.',
    'The rendered page contains internal links that are missing from the HTML of the server response.',
  ],
  auWhat_render_script_error: [
    'Beim Rendern traten unbehandelte Skriptfehler oder Hydrationswarnungen auf.',
    'Uncaught script errors or hydration warnings occurred while rendering.',
  ],
  auWhat_render_resource_blocked: [
    'robots.txt verbietet den Abruf eigener Skripte, die die Seite einbindet.',
    'robots.txt forbids fetching own scripts the page includes.',
  ],
  auWhat_http_redirect_missing: [
    'Die Adresse dieser Seite mit http:// antwortet selbst oder führt auf eine andere HTTP-Adresse oder Website statt auf HTTPS.',
    'The http:// address of this page answers itself or leads to another HTTP address or website instead of HTTPS.',
  ],
  auWhat_http_redirect_temporary: [
    'Die Adresse dieser Seite mit http:// leitet mit 302, 303 oder 307 auf HTTPS um.',
    'The http:// address of this page redirects to HTTPS with 302, 303 or 307.',
  ],
  auWhat_device_content_delta: [
    'Die Desktopfassung dieser Seite hat deutlich mehr Wörter oder eine H1, die mobil fehlt.',
    'The desktop version of this page has clearly more words or an H1 missing on mobile.',
  ],
  auWhat_device_metadata_delta: [
    'Status, Titel, Beschreibung, robots oder canonical unterscheiden sich zwischen mobilem und Desktop-Abruf.',
    'Status, title, description, robots or canonical differ between the mobile and the desktop request.',
  ],
  auWhat_device_structured_missing: [
    'Die Desktopfassung enthält mehr strukturierte Objekte als die Mobilfassung.',
    'The desktop version contains more structured items than the mobile version.',
  ],
  auWhat_device_links_missing: [
    'Die Desktopfassung verlinkt interne Ziele, die mobil fehlen.',
    'The desktop version links internal targets that are missing on mobile.',
  ],
  auWhat_mobile_alternate_invalid: [
    'Der mobile Abruf wird auf einen anderen Host umgeleitet, die Desktopseite nennt aber keine mobile Alternative.',
    'The mobile request is redirected to another host, but the desktop page names no mobile alternate.',
  ],
  auWhat_viewport_fixed: [
    'Das Viewport-Tag setzt eine feste Breite statt width=device-width.',
    'The viewport tag sets a fixed width instead of width=device-width.',
  ],
  auWhat_link_http_internal: [
    'Die Seite verlinkt Seiten der eigenen Website mit http://.',
    'The page links pages of its own website with http://.',
  ],
  fix_title_long: [
    'Kürze den Titel und stelle die wichtigsten Begriffe an den Anfang.',
    'Shorten the title and put the most important terms first.',
  ],
  fix_title_short: [
    'Ergänze den Titel um Thema und Nutzen der Seite.',
    'Extend the title with the topic and benefit of the page.',
  ],
  fix_description_long: [
    'Kürze die Beschreibung und stelle die Kernaussage nach vorne.',
    'Shorten the description and lead with the key message.',
  ],
  fix_description_short: [
    'Beschreibe Inhalt und Nutzen der Seite in ein bis zwei Sätzen.',
    'Describe the content and benefit of the page in one or two sentences.',
  ],
  fix_title_heading_same: [
    'Behalte die Formulierung, wenn sie passt. Sonst formuliere den Titel als prägnante Suchergebnis-Variante.',
    'Keep the wording if it fits. Otherwise write the title as a concise search result variant.',
  ],
  fix_text_encoding: [
    'Speichere Titel und Beschreibung als UTF-8 und prüfe die Zeichensatzangabe des Servers.',
    'Save title and description as UTF-8 and check the server charset declaration.',
  ],
  fix_robots_nofollow: [
    'Entferne nofollow aus Meta-Robots und X-Robots-Tag, wenn die Links gefunden werden sollen.',
    'Remove nofollow from robots meta and X-Robots-Tag if the links should be found.',
  ],
  fix_canonical_missing: [
    'Ergänze einen Canonical-Verweis auf die Seite selbst.',
    'Add a canonical link to the page itself.',
  ],
  fix_hreflang_invalid: [
    'Nutze gültige Codes wie de, de-AT oder x-default und vollständige Adressen.',
    'Use valid codes such as de, de-AT or x-default and complete addresses.',
  ],
  fix_hreflang_self: [
    'Ergänze in den hreflang-Angaben einen Verweis auf diese Seite in ihrer eigenen Sprache.',
    'Add a link to this page in its own language to the hreflang annotations.',
  ],
  fix_sitemap_noindex: [
    'Entferne die URL aus der Sitemap oder hebe noindex auf.',
    'Remove the URL from the sitemap or lift noindex.',
  ],
  fix_sitemap_canonical: [
    'Trage in der Sitemap die kanonische URL ein.',
    'List the canonical URL in the sitemap.',
  ],
  fix_html_large: [
    'Entferne eingebettete Daten, Inline-Skripte und überflüssiges Markup oder teile die Seite auf.',
    'Remove embedded data, inline scripts and needless markup or split the page.',
  ],
  fix_link_broken: [
    'Verlinke ein erreichbares Ziel oder stelle die Seite wieder her.',
    'Link to a reachable target or restore the page.',
  ],
  fix_link_redirect: [
    'Verlinke direkt das endgültige Ziel der Weiterleitung.',
    'Link directly to the final target of the redirect.',
  ],
  fix_link_noindex: [
    'Entferne den Link oder verlinke eine indexierbare Seite, falls noindex beabsichtigt ist.',
    'Remove the link or link an indexable page if noindex is intended.',
  ],
  fix_link_canonical: [
    'Verlinke die kanonische URL der Zielseite.',
    'Link the canonical URL of the target page.',
  ],
  fix_link_nofollow: [
    'Entferne nofollow von internen Links, deren Ziel gefunden werden soll.',
    'Remove nofollow from internal links whose target should be found.',
  ],
  fix_anchor_empty: [
    'Gib dem Link einen sichtbaren Text oder einen Bildtext, der das Ziel nennt.',
    'Give the link visible text or image text that names the target.',
  ],
  fix_anchor_generic: [
    'Ersetze den Text durch eine Beschreibung des Ziels.',
    'Replace the text with a description of the target.',
  ],
  fix_anchor_conflict: [
    'Formuliere für jedes Ziel einen eigenen Ankertext.',
    'Write a distinct anchor text for each target.',
  ],
  fix_link_body_missing: [
    'Verlinke im Fließtext passende Seiten zum Thema.',
    'Link related pages from the body text.',
  ],
  fix_links_orphan: [
    'Verlinke die Seite aus passenden Inhalten oder Menüs, oder entferne sie, falls sie nicht mehr gebraucht wird.',
    'Link the page from related content or menus, or remove it if it is no longer needed.',
  ],
  fix_links_weak: [
    'Verlinke die Seite aus weiteren thematisch passenden Seiten.',
    'Link the page from more related pages.',
  ],
  fix_image_unsized: [
    'Gib jedem Bild width und height im HTML an.',
    'Set width and height for each image in the HTML.',
  ],
  fix_mixed_content: ['Binde alle Dateien über https:// ein.', 'Load all files over https://.'],
  fix_form_insecure: ['Stelle das Formularziel auf https:// um.', 'Change the form target to https://.'],
  fix_link_script: [
    'Nutze für Navigation echte Adressen und für Aktionen Schaltflächen.',
    'Use real addresses for navigation and buttons for actions.',
  ],
  fix_structured_fields: [
    'Ergänze die fehlenden Pflichtfelder im JSON-LD.',
    'Add the missing required fields to the JSON-LD.',
  ],
  fix_structured_untyped: [
    'Gib jedem JSON-LD-Block einen passenden @type.',
    'Give each JSON-LD block a suitable @type.',
  ],
  fix_hsts_missing: [
    'Sende Strict-Transport-Security mit einem max-age von mindestens sechs Monaten, damit Browser nur noch https:// nutzen.',
    'Send Strict-Transport-Security with a max-age of at least six months, so browsers only use https://.',
  ],
  fix_security_headers: [
    'Ergänze am Server oder CDN Content-Security-Policy, X-Frame-Options oder frame-ancestors, X-Content-Type-Options: nosniff und Referrer-Policy.',
    'Add Content-Security-Policy, X-Frame-Options or frame-ancestors, X-Content-Type-Options: nosniff and Referrer-Policy at the server or CDN.',
  ],
  fix_response_slow: [
    'Prüfe Caching, Serverlast und langsame Datenbankabfragen.',
    'Check caching, the server load and slow database queries.',
  ],
  fix_response_very_slow: [
    'Cache die Seite oder beschleunige den Server, bevor du andere Performance-Arbeit angehst.',
    'Cache the page or speed up the server before other performance work.',
  ],
  fix_viewport_missing: [
    'Ergänze im Head das Meta-Tag viewport mit width=device-width, initial-scale=1.',
    'Add the viewport meta tag with width=device-width, initial-scale=1 to the head.',
  ],
  fix_sitemap_missing: [
    'Nimm die Seite in die XML-Sitemap auf oder setze sie auf noindex, wenn sie nicht gefunden werden soll.',
    'Add the page to the XML sitemap, or set it to noindex if it should not be found.',
  ],
  fix_links_dead_end: [
    'Verlinke von dieser Seite auf passende Seiten, mindestens auf eine übergeordnete oder Übersichtsseite.',
    'Link from this page to related pages, at least to a parent or overview page.',
  ],
  fix_content_short: [
    'Prüfe, ob die Seite ihre Frage beantwortet. Ergänze hilfreichen Text oder fasse sie mit einer passenden Seite zusammen.',
    'Check whether the page answers its question. Add helpful text or merge it with a related page.',
  ],
  fix_content_script_only: [
    'Liefere den Haupttext im HTML aus, etwa per serverseitigem Rendern, damit Suchmaschinen ihn ohne Skripte sehen.',
    'Deliver the main text in the HTML, for example with server-side rendering, so search engines see it without scripts.',
  ],
  fix_external_link_broken: [
    'Ersetze den Link durch eine funktionierende Adresse oder entferne ihn.',
    'Replace the link with a working address or remove it.',
  ],
  fix_external_link_redirect: [
    'Verlinke direkt auf die Zieladresse der Umleitung.',
    'Link straight to the address the redirect leads to.',
  ],
  fix_external_link_insecure: [
    'Verlinke die HTTPS-Adresse, wenn die andere Website sie anbietet.',
    'Link to the HTTPS address when the other website offers one.',
  ],
  fix_external_anchor_empty: [
    'Gib dem Link sichtbaren Text oder ein aria-label, das das Ziel benennt.',
    'Give the link visible text or an aria-label that names the destination.',
  ],
  fix_link_environment: [
    'Ersetze diese Links durch die öffentliche Adresse.',
    'Replace these links with the public address.',
  ],
  fix_link_redirect_broken: [
    'Repariere die Weiterleitung oder verlinke direkt die endgültige Seite.',
    'Fix the redirect or link straight to the final page.',
  ],
  fix_link_self: [
    'Entferne den Link oder verlinke eine passende andere Seite.',
    'Remove the link or point it to a related page.',
  ],
  fix_links_navigation_only: [
    'Verlinke die Seite aus dem Text passender Seiten.',
    'Link to the page from the text of related pages.',
  ],
  fix_depth_high: [
    'Verlinke die Seite aus einer Übersicht oder einer Seite näher an der Startseite.',
    'Link the page from an overview or a page closer to the homepage.',
  ],
  fix_sitemap_redirect: [
    'Trage statt der umleitenden URL diese Seite in die Sitemap ein.',
    'List this page in the sitemap instead of the redirecting URL.',
  ],
  fix_sitemap_error: [
    'Entferne die fehlerhaften URLs aus der Sitemap oder stelle die Seiten wieder her.',
    'Remove the faulty URLs from the sitemap or restore the pages.',
  ],
  fix_sitemap_blocked: [
    'Entferne die gesperrten URLs aus der Sitemap oder gib sie in robots.txt frei.',
    'Remove the blocked URLs from the sitemap or allow them in robots.txt.',
  ],
  fix_sitemap_unreadable: [
    'Mache die Sitemap-Dateien erreichbar und liefere gültiges XML nach sitemaps.org.',
    'Make the sitemap files reachable and serve valid XML per sitemaps.org.',
  ],
  fix_hreflang_duplicate: [
    'Gib jedem Sprachcode genau eine alternative URL.',
    'Give each language code exactly one alternate URL.',
  ],
  fix_hreflang_default: [
    'Ergänze eine hreflang-Angabe x-default, etwa für die Sprachauswahl oder die Hauptsprache.',
    'Add an x-default hreflang annotation, for example for the language picker or the main language.',
  ],
  fix_hreflang_canonical: [
    'Verweise in hreflang auf die kanonische URL jeder Sprachversion.',
    'Point hreflang to the canonical URL of each language version.',
  ],
  fix_dom_large: [
    'Reduziere die Zahl der HTML-Elemente, etwa durch seitenweises Laden langer Listen.',
    'Reduce the number of HTML elements, for example by loading long lists in pages.',
  ],
  fix_rendered_content_delta: [
    'Liefere Haupttext und H1 schon im HTML aus, etwa mit serverseitigem Rendern oder statischer Erzeugung.',
    'Deliver the main text and the H1 in the HTML response, for example with server-side rendering or static generation.',
  ],
  fix_rendered_metadata_delta: [
    'Liefere Titel, Canonical und Robots-Angabe endgültig im HTML aus und lass Skripte sie nicht ändern.',
    'Send the final title, canonical link and robots directive in the HTML response and keep scripts from changing them.',
  ],
  fix_rendered_links_delta: [
    'Gib Navigation und Inhaltslinks als <a href>-Elemente schon im HTML aus.',
    'Render navigation and content links as <a href> elements in the HTML response.',
  ],
  fix_render_script_error: [
    'Behebe die Skriptfehler und Hydrationswarnungen, damit die Seite ohne Interaktion vollständig rendert.',
    'Fix the uncaught errors and hydration warnings so the page renders completely without user interaction.',
  ],
  fix_render_resource_blocked: [
    'Erlaube Crawlern in robots.txt den Abruf der JavaScript-Dateien der Website.',
    'Allow crawlers to fetch the JavaScript files of the website in robots.txt.',
  ],
  fix_http_redirect_missing: [
    'Leite jede http://-Adresse dauerhaft (301 oder 308) auf dieselbe Seite mit https:// um.',
    'Redirect every http:// address permanently (301 or 308) to the same page over https://.',
  ],
  fix_http_redirect_temporary: [
    'Stelle die Umleitung von http:// auf https:// auf ein dauerhaftes 301 oder 308 um.',
    'Change the redirect from http:// to https:// to a permanent 301 or 308.',
  ],
  fix_device_content_delta: [
    'Zeige auf dem Smartphone denselben Hauptinhalt wie am Desktop. Einklappen ist erlaubt, Weglassen nicht.',
    'Show the same main content on phones as on desktop. Collapsing is fine, leaving it out is not.',
  ],
  fix_device_metadata_delta: [
    'Liefere Titel, Beschreibung, robots und canonical für beide Geräte gleich aus.',
    'Serve the same title, description, robots and canonical to both devices.',
  ],
  fix_device_structured_missing: [
    'Gib die strukturierten Daten auch in der Mobilfassung aus.',
    'Output the structured data in the mobile version too.',
  ],
  fix_device_links_missing: [
    'Verlinke wichtige Seiten auch in der Mobilfassung, etwa im Menü oder im Inhalt.',
    'Link important pages in the mobile version too, for example in the menu or the content.',
  ],
  fix_mobile_alternate_invalid: [
    'Ergänze auf der Desktopseite link rel=alternate mit media auf die mobile Adresse und dort ein canonical zurück, oder nutze eine responsive Seite.',
    'Add link rel=alternate with media to the mobile address on the desktop page and a canonical back there, or use one responsive page.',
  ],
  fix_viewport_fixed: [
    'Setze im Viewport-Tag content auf width=device-width, initial-scale=1.',
    'Set the content of the viewport tag to width=device-width, initial-scale=1.',
  ],
  fix_link_http_internal: [
    'Verlinke eigene Seiten mit https:// oder mit relativen Adressen.',
    'Link pages of your own website with https:// or with relative addresses.',
  ],
  auObsTitleChars: ['Zeichen im Titel', 'Characters in title'],
  auObsDescriptionChars: ['Zeichen in der Beschreibung', 'Characters in description'],
  auObsTitleHeading: ['Titel gleich H1', 'Title equals H1'],
  auObsEncoding: ['Fehlerhafte Zeichen gefunden', 'Garbled characters found'],
  auObsNofollow: ['nofollow gesetzt', 'nofollow present'],
  auObsCanonicalMissing: ['Canonical fehlt', 'Canonical missing'],
  auObsInvalidCodes: ['Ungültige hreflang-Angaben', 'Invalid hreflang annotations'],
  auObsLanguages: ['Angegebene Sprachen', 'Declared languages'],
  auObsCanonicalOther: ['Canonical auf andere URL', 'Canonical to another URL'],
  auObsBytes: ['Bytes HTML', 'Bytes of HTML'],
  auObsLinkBroken: ['Links auf Fehlerseiten', 'Links to error pages'],
  auObsLinkRedirect: ['Links auf Weiterleitungen', 'Links to redirects'],
  auObsLinkNoindex: ['Links auf noindex-Seiten', 'Links to noindex pages'],
  auObsLinkCanonical: ['Links auf nicht kanonische URLs', 'Links to non-canonical URLs'],
  auObsLinkNofollow: ['Interne nofollow-Links', 'Internal nofollow links'],
  auObsAnchorEmpty: ['Links ohne Ankertext', 'Links without anchor text'],
  auObsAnchorGeneric: ['Links mit nichtssagendem Text', 'Links with generic text'],
  auObsAnchorConflict: ['Mehrdeutige Ankertexte', 'Ambiguous anchor texts'],
  auObsBodyLinks: ['Interne Links im Inhalt', 'Internal links in content'],
  auObsIncoming: ['Verlinkende Seiten', 'Linking pages'],
  auObsUnsized: ['Bilder ohne Maße', 'Images without dimensions'],
  auObsMixed: ['Dateien über HTTP', 'Files over HTTP'],
  auObsForms: ['Formulare mit HTTP-Ziel', 'Forms with HTTP target'],
  auObsScriptLinks: ['Links mit Skript-Adresse', 'Links with script address'],
  auObsProfileFields: ['Profile mit fehlenden Pflichtfeldern', 'Profiles with missing required fields'],
  auObsUntyped: ['Blöcke ohne @type', 'Blocks without @type'],
  auObsHstsMissing: ['HSTS fehlt', 'HSTS missing'],
  auObsHeadersMissing: ['Fehlende Sicherheits-Header', 'Missing security headers'],
  auObsTtfb: ['Zeit bis zum ersten Byte', 'Time to first byte'],
  auObsViewportMissing: ['Viewport fehlt', 'Viewport missing'],
  auObsSitemapMissing: ['Nicht in der Sitemap', 'Not in the sitemap'],
  auObsExternalBroken: ['Defekte externe Ziele', 'Broken external targets'],
  auObsExternalRedirect: [
    'Dauerhaft umgeleitete externe Ziele',
    'Permanently redirected external targets',
  ],
  auObsExternalInsecure: ['Externe Ziele über HTTP', 'External targets over HTTP'],
  auObsExternalEmpty: ['Externe Links ohne Beschriftung', 'External links without a label'],
  auObsEnvironment: ['Links auf Testsysteme', 'Links to test systems'],
  auObsLoops: ['Ziele mit defekter Weiterleitung', 'Targets with a broken redirect'],
  auObsSelf: ['Links auf die Seite selbst', 'Links to the page itself'],
  auObsDepth: ['Klicks von der Startseite', 'Clicks from the homepage'],
  auObsListedRedirects: ['Umleitende Sitemap-Einträge', 'Redirecting sitemap entries'],
  auObsListingErrors: ['Fehlerhafte Sitemap-Einträge', 'Faulty sitemap entries'],
  auObsListingBlocked: ['Gesperrte Sitemap-Einträge', 'Blocked sitemap entries'],
  auObsListingFiles: ['Unlesbare Sitemap-Dateien', 'Unreadable sitemap files'],
  auObsDuplicateAlternates: ['Sprachcodes mit mehreren URLs', 'Language codes with several URLs'],
  auObsCanonicalTargets: [
    'Sprachziele mit fremdem Canonical',
    'Language targets with another canonical',
  ],
  auObsElements: ['Elemente im HTML', 'Elements in the HTML'],
  auObsRenderWords: ['Wörter erst nach Rendern', 'Words only after rendering'],
  auObsRenderMeta: ['Metadaten geändert', 'Metadata changed'],
  auObsRenderLinks: ['Links erst nach Rendern', 'Links only after rendering'],
  auObsRenderErrors: ['Skriptfehler', 'Script errors'],
  auObsRenderBlocked: ['Gesperrte Skripte', 'Blocked scripts'],
  auObsHttpServed: ['HTTP ohne Umleitung auf HTTPS', 'HTTP without redirect to HTTPS'],
  auObsHttpTemporary: ['Vorübergehende Umleitung', 'Temporary redirect'],
  auObsHttpLinks: ['Interne Ziele über HTTP', 'Internal targets over HTTP'],
  auObsDeviceWords: ['Wörter nur am Desktop', 'Words only on desktop'],
  auObsDeviceMeta: ['Abweichende Metadaten', 'Differing metadata'],
  auObsDeviceStructured: ['Objekte nur am Desktop', 'Items only on desktop'],
  auObsDeviceLinks: ['Ziele nur am Desktop', 'Targets only on desktop'],
  auObsMobileAlternate: ['Mobile Alternative fehlt', 'Mobile alternate missing'],
  auObsViewportFixed: ['Feste Viewport-Breite', 'Fixed viewport width'],
  auMilliseconds: ['{count, number} ms', '{count, number} ms'],
  auExternalTitle: ['Externe Linkziele', 'External link targets'],
  auExternal_broken: ['Defekt', 'Broken'],
  auExternal_redirect: ['Dauerhaft umgeleitet', 'Permanently redirected'],
  auExternal_insecure: ['Über HTTP', 'Over HTTP'],
  auExternal_environment: ['Testsystem', 'Test system'],
  auExternal_unverified: ['Nicht prüfbar', 'Not checkable'],
  auExternalUnverified: [
    '{count, plural, one {Ein externes Ziel war nicht prüfbar} other {{targets} externe Ziele waren nicht prüfbar}}: Bot-Schutz, Ratenbegrenzung, Zeitlimit, unsichere Adresse oder Prüfgrenze des Laufs.',
    '{count, plural, one {One external target could not be checked} other {{targets} external targets could not be checked}}: bot protection, rate limit, timeout, unsafe address or the run’s check limit.',
  ],
  auListingTitle: ['Sitemap-Einträge mit Problemen', 'Sitemap entries with problems'],
  auListing_errors: ['Fehler', 'Error'],
  auListing_blocked: ['Durch robots.txt gesperrt', 'Blocked by robots.txt'],
  auListing_files: ['Datei nicht lesbar', 'File unreadable'],
  // The problem list.
  auCat_reach: ['Erreichbarkeit', 'Availability'],
  auCat_index: ['Indexierbarkeit', 'Indexability'],
  auCat_meta: ['Meta-Angaben', 'Metadata'],
  auCat_content: ['Inhalt', 'Content'],
  auCat_links: ['Interne Links', 'Internal links'],
  auCat_images: ['Bilder', 'Images'],
  auCat_structured: ['Strukturierte Daten', 'Structured data'],
  auCat_security: ['Sicherheit', 'Security'],
  auIssueSearch: ['Problem, Regel oder Kategorie suchen', 'Search issue, rule or category'],
  auIssueLevels: ['Alle Schweregrade', 'All severities'],
  auIssueCategories: ['Alle Kategorien', 'All categories'],
  auIssueMoves: ['Alle Veränderungen', 'All changes'],
  auIssueMove_new: ['Neu', 'New'],
  auIssueMove_up: ['Mehr URLs', 'More URLs'],
  auIssueMove_down: ['Weniger URLs', 'Fewer URLs'],
  auIssueMove_same: ['Unverändert', 'Unchanged'],
  auIssueMove_gone: ['Nicht mehr gefunden', 'No longer found'],
  auIssueView: ['Darstellung', 'View'],
  auIssueGrouped: ['Gruppiert', 'Grouped'],
  auIssueTable: ['Tabelle', 'Table'],
  auIssueGone: ['Nicht mehr gefunden', 'No longer found'],
  auIssueEmpty: ['Keine Probleme für diese Auswahl', 'No issues match this selection'],
  auIssueUrls: [
    '{count, plural, one {# URL} other {# URLs}}',
    '{count, plural, one {# URL} other {# URLs}}',
  ],
  auIssueShown: [
    '{shown, number} von {total, plural, one {# Problem} other {# Problemen}}',
    '{shown, number} of {total, plural, one {# issue} other {# issues}}',
  ],
  auAgentCopy: ['Für Agent kopieren', 'Copy for agent'],
  auAgentCopied: ['Kopiert', 'Copied'],
  auAgentPrompt: [
    'Site Audit {domain}: offene Probleme. Jede Zeile nennt Schweregrad, Kategorie, Regel, betroffene URLs und den nächsten Schritt. Lies die betroffenen URLs je Regel aus dem Audit, behebe die Ursache in der gemeinsamen Vorlage und prüfe danach erneut.',
    'Site audit {domain}: open issues. Each line names severity, category, rule, affected URLs and the next step. Read the affected URLs per rule from the audit, fix the cause in the shared template and check again.',
  ],
} as const
