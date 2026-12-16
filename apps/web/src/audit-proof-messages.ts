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
} as const
