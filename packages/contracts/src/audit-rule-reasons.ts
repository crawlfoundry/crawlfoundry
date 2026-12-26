// What a rule measured (auWhat_) and why it matters (auWhy_), German and English. Numbers
// are filled in by ruleText.
export const ruleReasons = {
  auWhat_title_missing: [
    'Im geprüften HTML fehlt ein ausgefülltes title-Element.',
    'The checked HTML has no non-empty title element.',
  ],
  auWhy_title_missing: [
    'Ein aussagekräftiger Titel hilft, die Seite im Browser und in Suchergebnissen wiederzuerkennen.',
    'A descriptive title identifies the page in browser tabs and search results.',
  ],
  auWhat_title_multiple: [
    'Im geprüften HTML stehen mehrere ausgefüllte title-Elemente.',
    'The checked HTML contains multiple non-empty title elements.',
  ],
  auWhy_title_multiple: [
    'Mehrere title-Elemente können unterschiedliche Seitennamen liefern.',
    'Multiple title elements can present conflicting names for a page.',
  ],
  auWhat_heading_missing: [
    'Im HTML fehlt eine H1 mit lesbarem Text oder Bildbeschreibung.',
    'No H1 with readable text or image alt text was found in the HTML.',
  ],
  auWhy_heading_missing: [
    'Ohne Hauptüberschrift ist das zentrale Thema der Seite schwerer zu erkennen.',
    'A main heading helps readers identify the page’s subject.',
  ],
  auWhat_heading_multiple: [
    'Die Seite hat mehrere H1-Überschriften mit Inhalt.',
    'The page has more than one non-empty H1.',
  ],
  auWhy_heading_multiple: [
    'Mehrere Hauptüberschriften können die inhaltliche Hierarchie verschleiern. Prüfe die tatsächliche Gliederung.',
    'Multiple main headings may obscure the page hierarchy. Review the actual document outline.',
  ],
  auWhat_description_missing: [
    'Die Meta-Beschreibung fehlt oder ist leer.',
    'The meta description is missing or empty.',
  ],
  auWhy_description_missing: [
    'Ohne Beschreibung fehlt ein eigener Vorschlag für den Text im Suchergebnis.',
    'Without a description there is no suggested snippet for the search result.',
  ],
  auWhat_description_multiple: [
    'Die Seite enthält mehrere ausgefüllte Meta-Beschreibungen.',
    'The page contains multiple non-empty meta descriptions.',
  ],
  auWhy_description_multiple: [
    'Mehrere Beschreibungen geben widersprüchliche Hinweise für die Zusammenfassung der Seite.',
    'Multiple descriptions give conflicting suggestions for the page summary.',
  ],
  auWhat_language_missing: [
    'Am HTML-Element fehlt eine Sprachangabe im Attribut lang.',
    'The HTML element lacks a language declaration in the lang attribute.',
  ],
  auWhy_language_missing: [
    'Screenreader benötigen die Seitensprache für die richtige Aussprache.',
    'Screen readers rely on the page language for accurate pronunciation.',
  ],
  auWhat_alt_missing: [
    'Mindestens einem Bild fehlt das alt-Attribut. Ein bewusst leeres Attribut zählt hier nicht als Fehler.',
    'At least one image has no alt attribute. Intentionally empty attributes are excluded.',
  ],
  auWhy_alt_missing: [
    'Screenreader können die Bedeutung eines informativen Bildes ohne Textalternative nicht wiedergeben.',
    'Screen readers cannot convey the meaning of an informative image without a text alternative.',
  ],
  auWhat_noindex: [
    'Im HTML weist ein Robots-Meta-Element Suchmaschinen mit noindex oder none an, die URL nicht zu indexieren.',
    'A robots meta element tells search engines to exclude this URL with noindex or none.',
  ],
  auWhy_noindex: [
    'Die Anweisung schließt diese Seite von der Indexierung aus. Das kann bei internen Seiten beabsichtigt sein.',
    'The directive excludes this page from indexing. This may be intentional for internal pages.',
  ],
  auWhat_canonical_multiple: [
    'Die Seite nennt mehr als einen Canonical-Verweis.',
    'The page declares more than one canonical link.',
  ],
  auWhy_canonical_multiple: [
    'Mehrere kanonische URLs geben widersprüchliche Hinweise auf die bevorzugte Adresse.',
    'Multiple canonical URLs provide conflicting signals about the preferred address.',
  ],
  auWhat_jsonld_malformed: [
    'Im HTML enthält mindestens ein Skript vom Typ application/ld+json ungültiges JSON. Die Anzahl umfasst nur nachgewiesene Syntaxfehler. Übersprungene Blöcke bleiben ungeprüft.',
    'At least one application/ld+json script contains invalid JSON. Only confirmed syntax errors count. Skipped blocks remain unchecked.',
  ],
  auWhy_jsonld_malformed: [
    'Suchmaschinen können die Angaben im betroffenen Block nicht zuverlässig auslesen.',
    'Search engines cannot reliably read the information in the affected block.',
  ],
  auWhat_http_error: [
    'Beim Abruf hat der Server mit einem HTTP-Status der Gruppe 4xx oder 5xx geantwortet.',
    'The server returned a 4xx or 5xx HTTP status during this crawl.',
  ],
  auWhy_http_error: [
    'Statt des erwarteten Inhalts liefert die Zielseite einen HTTP-Fehler. Prüfe Status und verweisende Seite.',
    'The destination returned an HTTP error instead of the expected content. Check the status and referring page.',
  ],
  auWhat_canonical_target: [
    'Der Canonical-Verweis zeigt auf eine URL dieser Prüfung, die mit einem HTTP-Fehler antwortet, weiterleitet oder noindex enthält. Nicht abgerufene oder externe Ziele bleiben ungeprüft und zählen nicht.',
    'The canonical link points to a URL in this run that returns an HTTP error, redirects or contains noindex. Targets that were not fetched or are external remain unchecked and do not count.',
  ],
  auWhy_canonical_target: [
    'Ein Canonical-Verweis auf eine fehlerhafte, weitergeleitete oder mit noindex markierte URL ist ein widersprüchliches Signal. Suchmaschinen ignorieren es oder indexieren die falsche Seite.',
    'A canonical link to a URL that fails, redirects or is marked noindex sends a conflicting signal. Search engines ignore it or index the wrong page.',
  ],
  auWhat_hreflang_target: [
    'Mindestens ein hreflang-Verweis zeigt auf eine abgerufene URL mit HTTP-Fehler, Weiterleitung oder noindex. Nicht abgerufene oder externe Ziele bleiben ungeprüft.',
    'At least one hreflang link points to a fetched URL with an HTTP error, a redirect or noindex. Targets that were not fetched or are external remain unchecked.',
  ],
  auWhy_hreflang_target: [
    'Sprachversionen mit Fehler, Weiterleitung oder noindex werden nicht als Alternative ausgespielt.',
    'Language versions that fail, redirect or carry noindex are not served as alternates.',
  ],
  auWhat_hreflang_return: [
    'Eine abgerufene Sprachversion nennt diese Seite nicht in ihren eigenen hreflang-Angaben. Gezählt werden nur Ziele, deren Angaben vollständig gelesen wurden.',
    'A fetched language version does not list this page in its own hreflang annotations. Only targets whose annotations were read completely are counted.',
  ],
  auWhy_hreflang_return: [
    'Ohne gegenseitigen Verweis können Suchmaschinen die Zuordnung der Sprachversionen verwerfen.',
    'Without a link in both directions, search engines can discard the pairing of language versions.',
  ],
  auWhat_title_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat denselben Titel. Seiten mit noindex oder einem Canonical-Verweis auf eine andere URL werden nicht verglichen.',
    'At least one other indexable page in this run has the same title. Pages with noindex or a canonical link to another URL are not compared.',
  ],
  auWhy_title_duplicate: [
    'Gleiche Titel machen Seiten im Suchergebnis schwer unterscheidbar. Die Seiten konkurrieren um dieselben Suchanfragen.',
    'Identical titles make pages hard to tell apart in search results. The pages compete for the same queries.',
  ],
  auWhat_description_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat dieselbe Meta-Beschreibung. Seiten mit noindex oder einem Canonical-Verweis auf eine andere URL werden nicht verglichen.',
    'At least one other indexable page in this run has the same meta description. Pages with noindex or a canonical link to another URL are not compared.',
  ],
  auWhy_description_duplicate: [
    'Gleiche Beschreibungen liefern keinen eigenen Anreiz zum Klick auf die jeweilige Seite.',
    'Identical descriptions give searchers no specific reason to click on each page.',
  ],
  auWhat_heading_duplicate: [
    'Mindestens eine weitere indexierbare Seite dieser Prüfung hat dieselbe H1. Verglichen werden nur Seiten mit genau einer H1.',
    'At least one other indexable page in this run has the same H1. Only pages with exactly one H1 are compared.',
  ],
  auWhy_heading_duplicate: [
    'Gleiche Hauptüberschriften erschweren die Zuordnung eines eigenen Themas zu jeder Seite.',
    'Identical main headings make it harder to assign a distinct topic to each page.',
  ],
  auWhat_content_duplicate: [
    'Der bereinigte Haupttext stimmt mit mindestens einer weiteren indexierbaren Seite überein. Verglichen werden nur Seiten ab {minimum, number} Wörtern.',
    'The extracted main text matches at least one other indexable page. Only pages with at least {minimum, number} words are compared.',
  ],
  auWhy_content_duplicate: [
    'Bei identischem Haupttext wählt die Suchmaschine selbst eine Version. Die anderen Seiten erscheinen dann meist nicht.',
    'With identical main text, the search engine picks one version itself. The other pages then usually do not appear.',
  ],
  auWhat_redirect_chain: [
    'Mindestens eine intern aufgerufene Adresse erreichte diese Seite erst nach zwei oder mehr HTTP-Weiterleitungen.',
    'At least one internally requested address reached this page only after two or more HTTP redirects.',
  ],
  auWhy_redirect_chain: [
    'Jede weitere Weiterleitung verzögert den Aufruf und kostet Crawl-Budget. Bei langen Ketten brechen Suchmaschinen ab.',
    'Each extra redirect delays the request and uses crawl budget. Search engines give up on long chains.',
  ],
  auWhat_meta_refresh: [
    'Das ausgelieferte HTML enthält ein meta-Element mit http-equiv="refresh".',
    'The delivered HTML contains a meta element with http-equiv="refresh".',
  ],
  auWhy_meta_refresh: [
    'Ein Meta-Refresh wird erst im Browser ausgeführt. Er ist langsamer als eine HTTP-Weiterleitung und wird von Suchmaschinen nicht verlässlich gewertet.',
    'A meta refresh runs only in the browser. It is slower than an HTTP redirect and search engines do not reliably honor it.',
  ],
  auWhat_content_thin: [
    'Der ausgezeichnete Hauptbereich (main) dieser indexierbaren Seite enthält weniger als {count, number} Wörter. Seiten ohne main-Bereich und leere Bereiche, die ein Skript füllen könnte, werden nicht bewertet.',
    'The marked main area (main) of this indexable page contains fewer than {count, number} words. Pages without a main area and empty areas that a script could fill are not assessed.',
  ],
  auWhy_content_thin: [
    'Eine Inhaltsseite ohne nennenswerten Text bietet Suchenden wenig und wird selten gut bewertet.',
    'A content page without substantial text offers searchers little and rarely ranks well.',
  ],
  auWhat_title_long: [
    'Der Seitentitel hat mehr als {titleMax, number} Zeichen. Die Zeichenzahl allein beweist keine Kürzung.',
    'The page title has more than {titleMax, number} characters. Character count alone does not prove truncation.',
  ],
  auWhy_title_long: [
    'Lange Titel werden im Suchergebnis oft gekürzt. Wichtige Begriffe am Ende gehen dann verloren.',
    'Long titles are often cut in search results. Important terms at the end are then lost.',
  ],
  auWhat_title_short: [
    'Der Seitentitel hat weniger als {titleMin, number} Zeichen.',
    'The page title has fewer than {titleMin, number} characters.',
  ],
  auWhy_title_short: [
    'Ein sehr kurzer Titel beschreibt die Seite kaum und nutzt den Platz im Suchergebnis nicht.',
    'A very short title barely describes the page and wastes space in search results.',
  ],
  auWhat_description_long: [
    'Die Meta-Beschreibung hat mehr als {descriptionMax, number} Zeichen.',
    'The meta description has more than {descriptionMax, number} characters.',
  ],
  auWhy_description_long: [
    'Lange Beschreibungen werden meist gekürzt. Die Kernaussage sollte vorne stehen.',
    'Long descriptions are usually cut. The key message should come first.',
  ],
  auWhat_description_short: [
    'Die Meta-Beschreibung hat weniger als {descriptionMin, number} Zeichen.',
    'The meta description has fewer than {descriptionMin, number} characters.',
  ],
  auWhy_description_short: [
    'Eine sehr kurze Beschreibung gibt Suchenden wenig Anlass zum Klick. Suchmaschinen ersetzen sie oft.',
    'A very short description gives searchers little reason to click. Search engines often replace it.',
  ],
  auWhat_title_heading_same: [
    'Titel und einzige H1 stimmen nach Vereinheitlichung von Groß- und Kleinschreibung und Leerraum überein.',
    'Title and the only H1 match after folding case and whitespace.',
  ],
  auWhy_title_heading_same: [
    'Das ist zulässig. Ein eigener Titel kann im Suchergebnis aber zusätzlichen Kontext bieten.',
    'This is valid. A distinct title can still add context in search results.',
  ],
  auWhat_text_encoding: [
    'Titel oder Meta-Beschreibung enthalten ein Ersatzzeichen oder typische Zeichenfolgen falsch gelesener UTF-8-Texte.',
    'Title or meta description contain a replacement character or typical sequences of misread UTF-8 text.',
  ],
  auWhy_text_encoding: [
    'Fehlerhafte Zeichen erscheinen so im Suchergebnis und wirken unseriös.',
    'Garbled characters appear as such in search results and look untrustworthy.',
  ],
  auWhat_robots_nofollow: [
    'Das Meta-Robots-Element oder der X-Robots-Tag-Header enthält nofollow oder none.',
    'The robots meta element or the X-Robots-Tag header contains nofollow or none.',
  ],
  auWhy_robots_nofollow: [
    'Suchmaschinen folgen den Links dieser Seite nicht. Verlinkte Seiten werden schlechter gefunden.',
    'Search engines do not follow the links on this page. Linked pages are found less easily.',
  ],
  auWhat_canonical_missing: [
    'Die indexierbare Seite enthält keinen Canonical-Verweis.',
    'The indexable page contains no canonical link.',
  ],
  auWhy_canonical_missing: [
    'Ohne Canonical wählt die Suchmaschine bei Varianten mit Parametern oder Schreibweisen selbst die Haupt-URL.',
    'Without a canonical, the search engine picks the main URL itself when variants with parameters or spellings exist.',
  ],
  auWhat_hreflang_invalid: [
    'Mindestens eine hreflang-Angabe hat einen ungültigen Sprachcode oder keine gültige Adresse.',
    'At least one hreflang annotation has an invalid language code or no valid address.',
  ],
  auWhy_hreflang_invalid: [
    'Ungültige Sprach- oder Ländercodes und fehlerhafte Adressen werden ignoriert.',
    'Invalid language or region codes and broken addresses are ignored.',
  ],
  auWhat_hreflang_self: [
    'Die Seite nennt Sprachversionen, aber keinen hreflang-Verweis auf sich selbst.',
    'The page lists language versions but no hreflang link to itself.',
  ],
  auWhy_hreflang_self: [
    'Jede Sprachversion sollte sich selbst in ihren hreflang-Angaben nennen. Sonst kann die Zuordnung scheitern.',
    'Each language version should list itself in its hreflang annotations. Otherwise the pairing can fail.',
  ],
  auWhat_sitemap_noindex: [
    'Die Seite wurde über die Sitemap gefunden und trägt noindex. Seiten, die auch verlinkt waren, werden hier nicht erkannt.',
    'The page was found through the sitemap and carries noindex. Pages that were also linked are not detected here.',
  ],
  auWhy_sitemap_noindex: [
    'Die Sitemap meldet die Seite zur Indexierung, die Seite selbst verbietet sie. Das widersprüchliche Signal kostet Crawl-Budget.',
    'The sitemap submits the page for indexing while the page forbids it. The conflicting signal wastes crawl budget.',
  ],
  auWhat_sitemap_canonical: [
    'Die Seite wurde über die Sitemap gefunden und verweist per Canonical auf eine andere URL.',
    'The page was found through the sitemap and points to another URL with its canonical.',
  ],
  auWhy_sitemap_canonical: [
    'Eine Sitemap sollte nur kanonische URLs enthalten. Andere Einträge senden widersprüchliche Signale.',
    'A sitemap should list canonical URLs only. Other entries send conflicting signals.',
  ],
  auWhat_html_large: [
    'Das ausgelieferte HTML ist mindestens {bytes, number} Bytes groß.',
    'The delivered HTML is at least {bytes, number} bytes.',
  ],
  auWhy_html_large: [
    'Großes HTML verlängert Ladezeit und Verarbeitung. Suchmaschinen lesen sehr große Dokumente nur teilweise.',
    'Large HTML increases load and processing time. Search engines read very large documents only partly.',
  ],
  auWhat_link_broken: [
    'Die Seite verlinkt Adressen dieser Prüfung, die mit einem HTTP-Fehler antworteten.',
    'The page links to addresses in this run that returned an HTTP error.',
  ],
  auWhy_link_broken: [
    'Links auf Fehlerseiten führen Besucher ins Leere und verschwenden Crawl-Budget.',
    'Links to error pages lead visitors nowhere and waste crawl budget.',
  ],
  auWhat_link_redirect: [
    'Die Seite verlinkt Adressen dieser Prüfung, die weiterleiten.',
    'The page links to addresses in this run that redirect.',
  ],
  auWhy_link_redirect: [
    'Jeder Umweg über eine Weiterleitung verzögert den Aufruf und schwächt das interne Signal.',
    'Each detour through a redirect delays the request and weakens the internal signal.',
  ],
  auWhat_link_noindex: [
    'Die Seite verlinkt geprüfte Seiten mit noindex.',
    'The page links to checked pages with noindex.',
  ],
  auWhy_link_noindex: [
    'Interne Links auf noindex-Seiten lenken Besucher und Crawler auf Seiten, die nicht gefunden werden sollen.',
    'Internal links to noindex pages send visitors and crawlers to pages that should not be found.',
  ],
  auWhat_link_canonical: [
    'Die Seite verlinkt geprüfte Seiten, deren Canonical auf eine andere URL zeigt.',
    'The page links to checked pages whose canonical points to another URL.',
  ],
  auWhy_link_canonical: [
    'Links auf Varianten statt auf die kanonische URL senden widersprüchliche Signale.',
    'Links to variants instead of the canonical URL send conflicting signals.',
  ],
  auWhat_link_nofollow: [
    'Mindestens ein interner Link trägt rel="nofollow".',
    'At least one internal link carries rel="nofollow".',
  ],
  auWhy_link_nofollow: [
    'Mit nofollow geben interne Links kein Signal an die verlinkte Seite weiter.',
    'With nofollow, internal links pass no signal to the linked page.',
  ],
  auWhat_anchor_empty: [
    'Mindestens ein interner Link hat weder Text noch Bildtext, aria-label oder title.',
    'At least one internal link has no text, image text, aria-label or title.',
  ],
  auWhy_anchor_empty: [
    'Ohne Text oder Bezeichnung wissen weder Besucher noch Suchmaschinen, wohin der Link führt.',
    'Without text or a label, neither visitors nor search engines know where the link leads.',
  ],
  auWhat_anchor_generic: [
    'Mindestens ein interner Link lautet nur „mehr“, „hier“, „weiter“ oder ähnlich.',
    'At least one internal link reads only "more", "here", "continue" or similar.',
  ],
  auWhy_anchor_generic: [
    'Texte wie „mehr“ oder „hier“ beschreiben das Ziel nicht. Ein sprechender Ankertext hilft Besuchern und Suchmaschinen.',
    'Text such as "more" or "here" does not describe the target. Descriptive anchor text helps visitors and search engines.',
  ],
  auWhat_anchor_conflict: [
    'Im Inhaltsbereich führt derselbe Ankertext zu mindestens zwei verschiedenen Zielen dieser Seite.',
    'In the content area, the same anchor text leads to at least two different targets on this page.',
  ],
  auWhy_anchor_conflict: [
    'Derselbe Ankertext für verschiedene Ziele macht unklar, welche Seite zum Thema gehört.',
    'The same anchor text for different targets makes it unclear which page covers the topic.',
  ],
  auWhat_link_body_missing: [
    'Die indexierbare Seite mit mindestens {minimum, number} Wörtern hat keinen internen Link außerhalb von Navigation, Kopf- und Fußzeile.',
    'The indexable page with at least {minimum, number} words has no internal link outside navigation, header and footer.',
  ],
  auWhy_link_body_missing: [
    'Links aus dem Fließtext zeigen thematische Zusammenhänge und werden stärker gewichtet als Menülinks.',
    'Links from body text show topical relations and carry more weight than menu links.',
  ],
  auWhat_links_orphan: [
    'Keine andere geprüfte Seite verlinkt diese indexierbare Seite. Gilt nur, wenn alle Linklisten vollständig erfasst wurden.',
    'No other checked page links to this indexable page. Applies only when every link list was captured completely.',
  ],
  auWhy_links_orphan: [
    'Eine Seite ohne interne Links wird kaum gefunden und erhält kein internes Signal.',
    'A page without internal links is hardly found and receives no internal signal.',
  ],
  auWhat_links_weak: [
    'Nur eine andere geprüfte Seite verlinkt diese indexierbare Seite.',
    'Only one other checked page links to this indexable page.',
  ],
  auWhy_links_weak: [
    'Mit nur einer verlinkenden Seite hängt die Auffindbarkeit an einem einzigen Link.',
    'With only one linking page, discoverability depends on a single link.',
  ],
  auWhat_image_unsized: [
    'Mindestens ein Bild hat keine gültige Breite und Höhe im HTML.',
    'At least one image has no valid width and height in the HTML.',
  ],
  auWhy_image_unsized: [
    'Ohne Breite und Höhe verschiebt sich das Layout beim Laden. Das verschlechtert den CLS-Wert.',
    'Without width and height the layout shifts while loading. This worsens CLS.',
  ],
  auWhat_mixed_content: [
    'Die HTTPS-Seite bindet Bilder, Skripte, Stylesheets oder Medien über http:// ein.',
    'The HTTPS page embeds images, scripts, stylesheets or media over http://.',
  ],
  auWhy_mixed_content: [
    'Browser blockieren oder warnen bei HTTP-Dateien auf HTTPS-Seiten. Inhalte fehlen oder die Seite gilt als unsicher.',
    'Browsers block or warn about HTTP files on HTTPS pages. Content goes missing or the page is marked insecure.',
  ],
  auWhat_form_insecure: [
    'Die HTTPS-Seite enthält ein Formular mit einer http://-Zieladresse.',
    'The HTTPS page contains a form with an http:// target.',
  ],
  auWhy_form_insecure: [
    'Eingaben werden unverschlüsselt übertragen. Browser warnen vor dem Absenden.',
    'Input is sent unencrypted. Browsers warn before submitting.',
  ],
  auWhat_link_script: [
    'Mindestens ein Link nutzt eine javascript:-, vbscript:- oder data:-Adresse.',
    'At least one link uses a javascript:, vbscript: or data: address.',
  ],
  auWhy_link_script: [
    'Solche Links sind für Suchmaschinen keine Links und funktionieren ohne Skript nicht.',
    'Such links are not links for search engines and do not work without scripts.',
  ],
  auWhat_structured_fields: [
    'Ein unterstütztes Profil (etwa Produkt, Brotkrumen oder Veranstaltung) nennt nicht alle Pflichtfelder.',
    'A supported profile (such as product, breadcrumb or event) lacks required fields.',
  ],
  auWhy_structured_fields: [
    'Ohne Pflichtfelder kommt die Seite für erweiterte Suchergebnisse nicht in Frage.',
    'Without required fields the page is not eligible for rich results.',
  ],
  auWhat_structured_untyped: [
    'Mindestens ein JSON-LD-Block hat keinen @type.',
    'At least one JSON-LD block has no @type.',
  ],
  auWhy_structured_untyped: [
    'Ein Block ohne @type wird von Suchmaschinen nicht zugeordnet und bleibt wirkungslos.',
    'A block without @type cannot be assigned by search engines and has no effect.',
  ],
  auWhat_hsts_missing: [
    'Die Antwort enthält keinen Strict-Transport-Security-Header.',
    'The answer contains no Strict-Transport-Security header.',
  ],
  auWhy_hsts_missing: [
    'Ohne HSTS kann der erste Aufruf über http:// laufen und unterwegs abgefangen oder umgeleitet werden.',
    'Without HSTS the first visit can go over http:// and be intercepted or redirected on the way.',
  ],
  auWhat_security_headers: [
    'Mindestens einer fehlt: Content-Security-Policy, X-Frame-Options oder frame-ancestors, X-Content-Type-Options, Referrer-Policy.',
    'At least one is missing: Content-Security-Policy, X-Frame-Options or frame-ancestors, X-Content-Type-Options, Referrer-Policy.',
  ],
  auWhy_security_headers: [
    'Ohne diese Header ist die Seite leichter für Clickjacking und eingeschleuste Skripte angreifbar und gibt ihre volle Adresse an fremde Seiten weiter.',
    'Without these headers the page is more exposed to clickjacking and injected scripts and passes its full address to other sites.',
  ],
  auWhat_response_slow: [
    'Das erste Byte der HTML-Antwort kam nach mehr als {slowMs, number} ms.',
    'The first byte of the HTML answer arrived after more than {slowMs, number} ms.',
  ],
  auWhy_response_slow: [
    'Die Wartezeit bis zum ersten Byte verzögert jeden weiteren Ladeschritt und damit den LCP-Wert.',
    'The wait for the first byte delays every later loading step and with it LCP.',
  ],
  auWhat_response_very_slow: [
    'Das erste Byte der HTML-Antwort kam nach mehr als {verySlowMs, number} ms.',
    'The first byte of the HTML answer arrived after more than {verySlowMs, number} ms.',
  ],
  auWhy_response_very_slow: [
    'Mit dieser Wartezeit ist ein guter LCP-Wert kaum erreichbar. Suchmaschinen crawlen langsame Websites außerdem seltener.',
    'With this wait a good LCP is hardly reachable. Search engines also crawl slow sites less often.',
  ],
  auWhat_viewport_missing: [
    'Das HTML enthält kein Meta-Tag viewport.',
    'The HTML contains no viewport meta tag.',
  ],
  auWhy_viewport_missing: [
    'Ohne Viewport zeigen Smartphones die Desktop-Breite verkleinert an. Die Seite gilt dann nicht als mobilfreundlich.',
    'Without a viewport, phones show the desktop width scaled down. The page then does not count as mobile friendly.',
  ],
  auWhat_sitemap_missing: [
    'Die indexierbare Seite steht in keiner gelesenen XML-Sitemap.',
    'The indexable page is not listed in any XML sitemap read.',
  ],
  auWhy_sitemap_missing: [
    'Die Sitemap zeigt Suchmaschinen, welche Seiten zählen. Eine fehlende indexierbare Seite wird später oder gar nicht gefunden.',
    'The sitemap tells search engines which pages matter. A missing indexable page is found later or not at all.',
  ],
  auWhat_links_dead_end: [
    'Die indexierbare Seite enthält keinen Link auf eine andere interne Seite.',
    'The indexable page contains no link to another internal page.',
  ],
  auWhy_links_dead_end: [
    'Die Seite ist eine Sackgasse. Besucher und Crawler kommen von hier nicht weiter und die Seite gibt kein internes Signal weiter.',
    'The page is a dead end. Visitors and crawlers cannot continue from here and the page passes on no internal signal.',
  ],
  auWhat_content_short: [
    'Der Hauptbereich der indexierbaren Seite hat weniger als {shortWords, number} Wörter.',
    'The main area of the indexable page has fewer than {shortWords, number} words.',
  ],
  auWhy_content_short: [
    'Wenig Text beantwortet die Suchanfrage oft nur teilweise. Ausführlichere Seiten haben dann einen Vorsprung.',
    'Little text often answers the query only in part. More thorough pages then have the edge.',
  ],
  auWhat_content_script_only: [
    'Das gelieferte HTML hat keinen Text im Hauptbereich, aber Skripte. Der Text entsteht erst im Browser.',
    'The delivered HTML has no text in the main area but has scripts. The text only appears in the browser.',
  ],
  auWhy_content_script_only: [
    'Suchmaschinen führen JavaScript verzögert und nicht immer aus. Bis dahin sehen sie eine Seite ohne Text.',
    'Search engines run JavaScript late and not always. Until then they see a page without text.',
  ],
  auWhat_external_link_broken: [
    'Mindestens ein externes Linkziel antwortete mit einem Fehlerstatus oder hat keine öffentliche Adresse. Bot-Schutz und Ratenbegrenzung zählen nicht als Fehler.',
    'At least one external link target answered with an error status or has no public address. Bot protection and rate limits do not count as errors.',
  ],
  auWhy_external_link_broken: [
    'Ein Link ins Leere enttäuscht Besucher und lässt die Seite ungepflegt wirken. Suchmaschinen werten das als schwaches Qualitätssignal.',
    'A link to nowhere disappoints visitors and makes the page look neglected. Search engines read it as a weak quality signal.',
  ],
  auWhat_external_link_redirect: [
    'Mindestens ein externes Linkziel antwortete mit 301 oder 308.',
    'At least one external link target answered with 301 or 308.',
  ],
  auWhy_external_link_redirect: [
    'Jede Umleitung kostet Ladezeit. Eine dauerhafte Umleitung zeigt, dass die verlinkte Adresse veraltet ist.',
    'Every redirect costs load time. A permanent redirect shows that the linked address is outdated.',
  ],
  auWhat_external_link_insecure: [
    'Die HTTPS-Seite verlinkt mindestens ein Ziel mit einer http://-Adresse.',
    'The HTTPS page links at least one target with an http:// address.',
  ],
  auWhy_external_link_insecure: [
    'Ein Wechsel von HTTPS auf HTTP warnt Besucher im Browser und gibt die Verbindung ungeschützt weiter.',
    'A switch from HTTPS to HTTP warns visitors in the browser and hands the visit on unprotected.',
  ],
  auWhat_external_anchor_empty: [
    'Mindestens ein Link auf eine andere Website hat weder Text noch aria-label, aria-labelledby oder title.',
    'At least one link to another website has no text and no aria-label, aria-labelledby or title.',
  ],
  auWhy_external_anchor_empty: [
    'Ohne Text oder Label wissen Besucher mit Screenreader und Suchmaschinen nicht, wohin der Link führt.',
    'Without text or a label, screen reader users and search engines cannot tell where the link leads.',
  ],
  auWhat_link_environment: [
    'Die Seite verlinkt localhost, eine private IP-Adresse, eine interne Endung oder eine Staging-Subdomain der Website. Solche Ziele werden nie abgerufen.',
    'The page links localhost, a private IP address, an internal suffix or a staging subdomain of the website. Such targets are never requested.',
  ],
  auWhy_link_environment: [
    'Besucher erreichen localhost, Staging-Systeme und private Adressen nicht. Der Link verrät außerdem interne Systeme.',
    'Visitors cannot reach localhost, staging systems or private addresses. The link also reveals internal systems.',
  ],
  auWhat_link_redirect_broken: [
    'Mindestens ein interner Link führt auf eine Weiterleitung, die sich im Kreis dreht, mehr als fünf Sprünge braucht, kein Ziel nennt oder die Website verlässt.',
    'At least one internal link leads to a redirect that loops, needs more than five hops, names no target or leaves the website.',
  ],
  auWhy_link_redirect_broken: [
    'Eine Schleife oder eine Weiterleitung ohne Ziel endet für Besucher und Crawler ohne Seite.',
    'A loop or a redirect without a target ends without a page for visitors and crawlers.',
  ],
  auWhat_link_self: [
    'Der Hauptinhalt verlinkt die eigene URL.',
    'The main content links the page’s own URL.',
  ],
  auWhy_link_self: [
    'Ein Link im Text auf dieselbe Seite bringt Besucher nicht weiter und verbraucht einen Platz für einen hilfreichen Link.',
    'A link in the text to the same page takes visitors nowhere and uses a spot for a helpful link.',
  ],
  auWhat_links_navigation_only: [
    'Alle gemessenen internen Links auf diese indexierbare Seite stehen in Navigation, Header oder Footer.',
    'Every measured internal link to this indexable page sits in navigation, header or footer.',
  ],
  auWhy_links_navigation_only: [
    'Links aus dem Text geben Suchmaschinen Zusammenhang und Gewicht. Menü- und Footerlinks allein tragen wenig über das Thema.',
    'Links from the text give search engines context and weight. Menu and footer links alone say little about the topic.',
  ],
  auWhat_depth_high: [
    'Die indexierbare Seite ist über Links erst nach {clicks, number} oder mehr Klicks von der Startseite erreichbar.',
    'The indexable page is reached by links only after {clicks, number} or more clicks from the homepage.',
  ],
  auWhy_depth_high: [
    'Tief liegende Seiten werden seltener gecrawlt und bekommen weniger internes Gewicht. Besucher finden sie schwer.',
    'Deep pages are crawled less often and get less internal weight. Visitors find them hard to reach.',
  ],
  auWhat_sitemap_redirect: [
    'Mindestens eine URL aus der Sitemap leitet auf diese Seite weiter.',
    'At least one URL from the sitemap redirects to this page.',
  ],
  auWhy_sitemap_redirect: [
    'Eine Sitemap soll nur endgültige URLs nennen. Umleitende Einträge verschwenden Crawlbudget und schwächen das Signal der Sitemap.',
    'A sitemap should list only final URLs. Redirecting entries waste crawl budget and weaken the sitemap signal.',
  ],
  auWhat_sitemap_error: [
    'URLs aus der Sitemap antworteten mit einem Fehlerstatus oder waren nicht erreichbar. Der Befund steht auf der Startseite.',
    'URLs from the sitemap answered with an error status or could not be reached. The finding sits on the homepage.',
  ],
  auWhy_sitemap_error: [
    'Fehlerhafte Einträge zeigen Suchmaschinen eine ungepflegte Sitemap. Sie vertrauen ihr dann weniger.',
    'Faulty entries show search engines a neglected sitemap. They then trust it less.',
  ],
  auWhat_sitemap_blocked: [
    'URLs aus der Sitemap sind durch robots.txt gesperrt. Der Befund steht auf der Startseite.',
    'URLs from the sitemap are blocked by robots.txt. The finding sits on the homepage.',
  ],
  auWhy_sitemap_blocked: [
    'Die Sitemap bittet um das Crawlen, robots.txt verbietet es. Suchmaschinen erhalten widersprüchliche Signale.',
    'The sitemap asks for crawling and robots.txt forbids it. Search engines get conflicting signals.',
  ],
  auWhat_sitemap_unreadable: [
    'Eine in robots.txt oder einem Sitemap-Index genannte Datei oder /sitemap.xml antwortete, ist aber kein gültiges Sitemap-XML. Der Befund steht auf der Startseite.',
    'A file named in robots.txt or a sitemap index, or /sitemap.xml, answered but is not valid sitemap XML. The finding sits on the homepage.',
  ],
  auWhy_sitemap_unreadable: [
    'Eine unlesbare Sitemap meldet ihre Seiten nicht. Neue Inhalte werden später gefunden.',
    'An unreadable sitemap reports none of its pages. New content is found later.',
  ],
  auWhat_hreflang_duplicate: [
    'Mindestens ein hreflang-Code verweist auf zwei oder mehr unterschiedliche URLs.',
    'At least one hreflang code points to two or more different URLs.',
  ],
  auWhy_hreflang_duplicate: [
    'Nennt ein Sprachcode zwei Ziele, wissen Suchmaschinen nicht, welche Version sie zeigen sollen, und ignorieren die Angaben oft.',
    'If a language code names two targets, search engines cannot tell which version to show and often ignore the annotations.',
  ],
  auWhat_hreflang_default: [
    'Die Seite nennt mindestens zwei Sprachversionen, aber keine x-default-Angabe.',
    'The page names at least two language versions but no x-default annotation.',
  ],
  auWhy_hreflang_default: [
    'x-default nennt die Seite für alle übrigen Sprachen. Ohne sie wählt die Suchmaschine selbst.',
    'x-default names the page for every other language. Without it the search engine picks one itself.',
  ],
  auWhat_hreflang_canonical: [
    'Mindestens eine gemessene Sprachversion setzt ein Canonical auf eine andere URL.',
    'At least one measured language version sets a canonical to another URL.',
  ],
  auWhy_hreflang_canonical: [
    'hreflang und Canonical widersprechen sich. Suchmaschinen verwerfen dann oft die Sprachzuordnung.',
    'hreflang and canonical contradict each other. Search engines then often drop the language mapping.',
  ],
  auWhat_dom_large: [
    'Das HTML enthält mehr als {elements, number} Elemente.',
    'The HTML contains more than {elements, number} elements.',
  ],
  auWhy_dom_large: [
    'Viele Elemente verlangsamen Aufbau und Interaktion im Browser, besonders auf Smartphones.',
    'Many elements slow down rendering and interaction in the browser, especially on phones.',
  ],
  auWhat_rendered_content_delta: [
    'Nach dem Rendern zeigt die Seite deutlich mehr Text oder erst dann eine H1 als im HTML der Serverantwort.',
    'After rendering, the page shows clearly more text, or only then an H1, than the HTML of the server response.',
  ],
  auWhy_rendered_content_delta: [
    'Suchmaschinen rendern JavaScript erst später und nicht immer. KI-Crawler lesen meist nur das HTML. Text, der erst im Browser entsteht, wird dann spät oder gar nicht gefunden.',
    'Search engines render JavaScript later and not always. AI crawlers mostly read only the HTML. Text created in the browser is then found late or not at all.',
  ],
  auWhat_rendered_metadata_delta: [
    'Titel, Canonical oder Robots-Angabe unterscheiden sich zwischen HTML und gerenderter Seite, oder ein Skript leitet weiter.',
    'Title, canonical or robots directive differ between the HTML and the rendered page, or a script redirects.',
  ],
  auWhy_rendered_metadata_delta: [
    'Suchmaschinen lesen Titel, Canonical und Robots zuerst im HTML. Ändert ein Skript sie, wirken widersprüchliche Signale. Ein noindex im HTML kann das Rendern sogar ganz verhindern.',
    'Search engines read title, canonical and robots in the HTML first. When a script changes them, the signals contradict each other. A noindex in the HTML can even prevent rendering.',
  ],
  auWhat_rendered_links_delta: [
    'Die gerenderte Seite enthält interne Links, die im HTML der Serverantwort fehlen.',
    'The rendered page contains internal links that are missing from the HTML of the server response.',
  ],
  auWhy_rendered_links_delta: [
    'Links, die erst ein Skript erzeugt, entdecken Crawler später oder nicht. Seiten dahinter werden dann langsamer gefunden und erhalten weniger interne Stärke.',
    'Crawlers discover links created by scripts later or not at all. Pages behind them are found more slowly and receive less internal strength.',
  ],
  auWhat_render_script_error: [
    'Beim Rendern traten unbehandelte Skriptfehler oder Hydrationswarnungen auf.',
    'Uncaught script errors or hydration warnings occurred while rendering.',
  ],
  auWhy_render_script_error: [
    'Ein Fehler beim Rendern kann Inhalte, Links oder Metadaten unvollständig lassen. Suchmaschinen sehen dann eine andere Seite als Besucher.',
    'An error while rendering can leave content, links or metadata incomplete. Search engines then see a different page than visitors.',
  ],
  auWhat_render_resource_blocked: [
    'robots.txt verbietet den Abruf eigener Skripte, die die Seite einbindet.',
    'robots.txt forbids fetching own scripts the page includes.',
  ],
  auWhy_render_resource_blocked: [
    'Suchmaschinen halten sich auch beim Rendern an robots.txt. Gesperrte Skripte fehlen ihnen, und die Seite kann für sie leer oder kaputt aussehen.',
    'Search engines follow robots.txt while rendering too. Blocked scripts are missing for them, and the page can look empty or broken.',
  ],
  auWhat_http_redirect_missing: [
    'Die Adresse dieser Seite mit http:// antwortet selbst oder führt auf eine andere HTTP-Adresse oder Website statt auf HTTPS.',
    'The http:// address of this page answers itself or leads to another HTTP address or website instead of HTTPS.',
  ],
  auWhy_http_redirect_missing: [
    'Alte Links und Lesezeichen führen weiter auf die HTTP-Adresse. Ohne Umleitung bleiben zwei Fassungen erreichbar, Signale teilen sich auf und Besucher landen ungeschützt.',
    'Old links and bookmarks still lead to the HTTP address. Without a redirect two versions stay reachable, signals split and visitors land unprotected.',
  ],
  auWhat_http_redirect_temporary: [
    'Die Adresse dieser Seite mit http:// leitet mit 302, 303 oder 307 auf HTTPS um.',
    'The http:// address of this page redirects to HTTPS with 302, 303 or 307.',
  ],
  auWhy_http_redirect_temporary: [
    'Eine vorübergehende Umleitung sagt Suchmaschinen, dass die HTTP-Adresse zurückkommt. Sie behalten sie dann länger im Index als nötig.',
    'A temporary redirect tells search engines that the HTTP address will return. They then keep it in the index longer than needed.',
  ],
  auWhat_link_http_internal: [
    'Die Seite verlinkt Seiten der eigenen Website mit http://.',
    'The page links pages of its own website with http://.',
  ],
  auWhy_link_http_internal: [
    'Jeder Klick auf einen HTTP-Link kostet eine Umleitung, und Crawler folgen erst der alten Adresse. Ohne Umleitung landen Besucher auf der unsicheren Fassung.',
    'Every click on an HTTP link costs a redirect, and crawlers follow the old address first. Without a redirect visitors land on the insecure version.',
  ],
  auWhat_device_content_delta: [
    'Die Desktopfassung dieser Seite hat deutlich mehr Wörter oder eine H1, die mobil fehlt.',
    'The desktop version of this page has clearly more words or an H1 missing on mobile.',
  ],
  auWhy_device_content_delta: [
    'Google bewertet die Mobilfassung. Text, der nur am Desktop steht, zählt für das Ranking nicht.',
    'Google ranks the mobile version. Text shown only on desktop does not count for ranking.',
  ],
  auWhat_device_metadata_delta: [
    'Status, Titel, Beschreibung, robots oder canonical unterscheiden sich zwischen mobilem und Desktop-Abruf.',
    'Status, title, description, robots or canonical differ between the mobile and the desktop request.',
  ],
  auWhy_device_metadata_delta: [
    'Google liest Titel, robots und canonical der Mobilfassung. Abweichende Werte am Desktop täuschen über das, was im Index landet.',
    'Google reads title, robots and canonical of the mobile version. Different desktop values hide what ends up in the index.',
  ],
  auWhat_device_structured_missing: [
    'Die Desktopfassung enthält mehr strukturierte Objekte als die Mobilfassung.',
    'The desktop version contains more structured items than the mobile version.',
  ],
  auWhy_device_structured_missing: [
    'Google liest strukturierte Daten nur aus der Mobilfassung. Fehlen sie dort, entfallen Rich Results.',
    'Google reads structured data from the mobile version only. Missing there, rich results are lost.',
  ],
  auWhat_device_links_missing: [
    'Die Desktopfassung verlinkt interne Ziele, die mobil fehlen.',
    'The desktop version links internal targets that are missing on mobile.',
  ],
  auWhy_device_links_missing: [
    'Google folgt den Links der Mobilfassung. Seiten, die nur am Desktop verlinkt sind, werden schwächer gefunden und gewichtet.',
    'Google follows the links of the mobile version. Pages linked only on desktop are found and weighted less.',
  ],
  auWhat_mobile_alternate_invalid: [
    'Der mobile Abruf wird auf einen anderen Host umgeleitet, die Desktopseite nennt aber keine mobile Alternative.',
    'The mobile request is redirected to another host, but the desktop page names no mobile alternate.',
  ],
  auWhy_mobile_alternate_invalid: [
    'Ohne gegenseitige Verweise erkennt Google mobile und Desktopadresse nicht als dieselbe Seite. Signale teilen sich auf.',
    'Without mutual annotations Google does not see the mobile and desktop address as one page. Signals split.',
  ],
  auWhat_viewport_fixed: [
    'Das Viewport-Tag setzt eine feste Breite statt width=device-width.',
    'The viewport tag sets a fixed width instead of width=device-width.',
  ],
  auWhy_viewport_fixed: [
    'Ohne width=device-width zeigt das Smartphone die Desktopansicht verkleinert. Texte werden zu klein und Ziele schwer tippbar.',
    'Without width=device-width phones show the desktop layout scaled down. Text gets too small and targets hard to tap.',
  ],
} as const satisfies Record<string, readonly [de: string, en: string]>
