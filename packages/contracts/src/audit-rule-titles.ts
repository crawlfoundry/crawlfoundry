// The title of every rule and how to fix it (fix_), German and English. See ruleText.
export const ruleTitles = {
  title_missing: ['Seitentitel fehlt', 'Missing page title'],
  fix_title_missing: [
    'Gib der Seite im HTML-Kopf einen kurzen Titel, der ihr Thema nennt. Er erscheint auch im Browsertab.',
    'Add a short, descriptive title in the page head. It also labels the browser tab.',
  ],
  title_multiple: ['Mehrere Seitentitel', 'Multiple page titles'],
  fix_title_multiple: [
    'Behalte in der Vorlage genau einen aussagekräftigen Seitentitel.',
    'Keep one descriptive page title in the template.',
  ],
  heading_missing: ['Hauptüberschrift fehlt', 'Missing main heading'],
  fix_heading_missing: [
    'Setze eine sichtbare H1 über den Hauptinhalt, die das Thema der Seite nennt.',
    'Add a visible H1 above the main content that describes the page.',
  ],
  heading_multiple: ['Mehrere Hauptüberschriften', 'Multiple main headings'],
  fix_heading_multiple: [
    'Prüfe die Gliederung. Markiere den Seitentitel als H1 und ordne Unterthemen darunter ein.',
    'Review the structure. Use an H1 for the page heading and nest subheadings below it.',
  ],
  description_missing: ['Meta-Beschreibung fehlt', 'Missing meta description'],
  fix_description_missing: [
    'Fasse den Seiteninhalt im Meta-Tag „description“ knapp zusammen. Suchmaschinen können den Text im Suchergebnis verwenden.',
    'Add a concise summary to the description meta tag. Search engines may use it in search results.',
  ],
  description_multiple: ['Mehrere Meta-Beschreibungen', 'Multiple meta descriptions'],
  fix_description_multiple: [
    'Entferne doppelte Beschreibungen aus der Vorlage und behalte eine passende Zusammenfassung.',
    'Remove duplicate descriptions from the template and keep one relevant summary.',
  ],
  language_missing: ['Seitensprache fehlt', 'Missing page language'],
  fix_language_missing: [
    'Gib die Sprache am html-Element an, etwa lang="de". So können Screenreader die richtige Aussprache wählen.',
    'Set the lang attribute on the html element, for example lang="en", so screen readers can choose a pronunciation.',
  ],
  alt_missing: ['Bild ohne Alt-Attribut', 'Missing image alt attribute'],
  fix_alt_missing: [
    'Beschreibe aussagekräftige Bilder im Alt-Attribut. Bei rein dekorativen Bildern bleibt das Attribut leer.',
    'Describe meaningful images in the alt attribute. Use an empty alt attribute for decorative images.',
  ],
  noindex: ['Indexierung ausgeschlossen', 'Indexing disabled'],
  fix_noindex: [
    'Prüfe, ob die Seite in Suchergebnissen erscheinen soll. Entferne „noindex“ nur dann.',
    'Check whether this page should appear in search results before removing noindex.',
  ],
  canonical_multiple: ['Mehrere kanonische URLs', 'Multiple canonical URLs'],
  fix_canonical_multiple: [
    'Bestimme die bevorzugte URL der Seite und behalte im HTML nur den passenden Canonical-Verweis.',
    'Choose the preferred URL for this page. Keep only the corresponding canonical link in the HTML.',
  ],
  jsonld_malformed: ['Fehlerhaftes JSON-LD', 'Malformed JSON-LD'],
  fix_jsonld_malformed: [
    'Prüfe die JSON-LD-Blöcke im ausgelieferten HTML. Korrigiere Anführungszeichen, Kommas und Klammern in der Vorlage und prüfe die Seite erneut.',
    'Check the JSON-LD blocks in the delivered HTML. Correct quotes, commas and brackets in the template and check the page again.',
  ],
  http_error: ['Seite nicht erreichbar', 'Page returned an error'],
  fix_http_error: [
    'Prüfe das Ziel und seinen Verweis. Stelle den Inhalt unter der verlinkten URL wieder bereit oder korrigiere den Link.',
    'Check the destination and its referring link. Restore the page at the linked address or update the link.',
  ],
  canonical_target: ['Ungültiges Canonical-Ziel', 'Invalid canonical target'],
  fix_canonical_target: [
    'Setze den Canonical-Verweis auf die endgültige, direkt erreichbare und indexierbare URL oder auf die Seite selbst. Prüfe die Seite danach erneut.',
    'Point the canonical link to the final, directly reachable and indexable URL or to the page itself. Then check the page again.',
  ],
  hreflang_target: ['Fehlerhafte hreflang-Ziele', 'Invalid hreflang targets'],
  fix_hreflang_target: [
    'Verweise in den hreflang-Angaben direkt auf die endgültigen, indexierbaren Sprachversionen. Prüfe die Seite danach erneut.',
    'Point the hreflang annotations directly to the final, indexable language versions. Then check the page again.',
  ],
  hreflang_return: ['Fehlende hreflang-Rückverweise', 'Missing hreflang return links'],
  fix_hreflang_return: [
    'Ergänze auf der genannten Sprachversion einen hreflang-Verweis auf diese Seite. Prüfe danach erneut.',
    'Add an hreflang link to this page on the named language version. Then check again.',
  ],
  title_duplicate: ['Doppelter Seitentitel', 'Duplicate page title'],
  fix_title_duplicate: [
    'Formuliere für jede Seite einen eigenen Titel. Fasse echte Doppelungen zusammen oder verweise per Canonical auf die Hauptseite.',
    'Write a distinct title for each page. Merge true duplicates or point them to the main page with a canonical link.',
  ],
  description_duplicate: ['Doppelte Meta-Beschreibung', 'Duplicate meta description'],
  fix_description_duplicate: [
    'Schreibe für jede Seite eine eigene Beschreibung, die ihren Inhalt zusammenfasst.',
    'Write a distinct description for each page that summarizes its content.',
  ],
  heading_duplicate: ['Doppelte H1-Überschrift', 'Duplicate H1 heading'],
  fix_heading_duplicate: [
    'Gib jeder Seite eine eigene H1, die ihr Thema benennt.',
    'Give each page its own H1 that names its topic.',
  ],
  content_duplicate: ['Identischer Haupttext', 'Identical main text'],
  fix_content_duplicate: [
    'Fasse die Seiten zusammen, leite eine Version weiter oder verweise per Canonical auf die Hauptseite. Alternativ ergänzt du eigenen Inhalt.',
    'Merge the pages, redirect one version or point to the main page with a canonical link. Alternatively add distinct content.',
  ],
  redirect_chain: ['Weiterleitungskette', 'Redirect chain'],
  fix_redirect_chain: [
    'Leite die aufgerufene Adresse in einem Schritt auf diese Seite weiter und verlinke intern direkt das endgültige Ziel.',
    'Redirect the requested address to this page in a single step and link internally to the final destination.',
  ],
  meta_refresh: ['Meta-Refresh', 'Meta refresh'],
  fix_meta_refresh: [
    'Ersetze den Meta-Refresh durch eine serverseitige 301-Weiterleitung oder entferne ihn.',
    'Replace the meta refresh with a server-side 301 redirect or remove it.',
  ],
  content_thin: ['Leerer oder kurzer Hauptinhalt', 'Empty or thin main content'],
  fix_content_thin: [
    'Ergänze hilfreichen Inhalt im Hauptbereich, fasse die Seite mit einer passenden zusammen oder setze sie auf noindex, wenn sie nicht gefunden werden soll.',
    'Add helpful content to the main area, merge the page with a related one or set it to noindex if it should not be found.',
  ],
  title_long: ['Titel ist lang', 'Title is long'],
  fix_title_long: [
    'Kürze den Titel und stelle die wichtigsten Begriffe an den Anfang.',
    'Shorten the title and put the most important terms first.',
  ],
  title_short: ['Titel ist kurz', 'Title is short'],
  fix_title_short: [
    'Ergänze den Titel um Thema und Nutzen der Seite.',
    'Extend the title with the topic and benefit of the page.',
  ],
  description_long: ['Meta-Beschreibung ist lang', 'Meta description is long'],
  fix_description_long: [
    'Kürze die Beschreibung und stelle die Kernaussage nach vorne.',
    'Shorten the description and lead with the key message.',
  ],
  description_short: ['Meta-Beschreibung ist kurz', 'Meta description is short'],
  fix_description_short: [
    'Beschreibe Inhalt und Nutzen der Seite in ein bis zwei Sätzen.',
    'Describe the content and benefit of the page in one or two sentences.',
  ],
  title_heading_same: ['Titel und H1 sind identisch', 'Title and H1 are identical'],
  fix_title_heading_same: [
    'Behalte die Formulierung, wenn sie passt. Sonst formuliere den Titel als prägnante Suchergebnis-Variante.',
    'Keep the wording if it fits. Otherwise write the title as a concise search result variant.',
  ],
  text_encoding: [
    'Fehlerhafte Zeichen in Titel oder Beschreibung',
    'Garbled characters in title or description',
  ],
  fix_text_encoding: [
    'Speichere Titel und Beschreibung als UTF-8 und prüfe die Zeichensatzangabe des Servers.',
    'Save title and description as UTF-8 and check the server charset declaration.',
  ],
  robots_nofollow: ['Seite verbietet das Folgen ihrer Links', 'Page blocks following its links'],
  fix_robots_nofollow: [
    'Entferne nofollow aus Meta-Robots und X-Robots-Tag, wenn die Links gefunden werden sollen.',
    'Remove nofollow from robots meta and X-Robots-Tag if the links should be found.',
  ],
  canonical_missing: ['Canonical-Selbstverweis fehlt', 'Self-referencing canonical missing'],
  fix_canonical_missing: [
    'Ergänze einen Canonical-Verweis auf die Seite selbst.',
    'Add a canonical link to the page itself.',
  ],
  hreflang_invalid: ['Ungültige hreflang-Angaben', 'Invalid hreflang annotations'],
  fix_hreflang_invalid: [
    'Nutze gültige Codes wie de, de-AT oder x-default und vollständige Adressen.',
    'Use valid codes such as de, de-AT or x-default and complete addresses.',
  ],
  hreflang_self: ['hreflang-Selbstverweis fehlt', 'hreflang self-reference missing'],
  fix_hreflang_self: [
    'Ergänze in den hreflang-Angaben einen Verweis auf diese Seite in ihrer eigenen Sprache.',
    'Add a link to this page in its own language to the hreflang annotations.',
  ],
  sitemap_noindex: ['Sitemap-URL mit noindex', 'Sitemap URL with noindex'],
  fix_sitemap_noindex: [
    'Entferne die URL aus der Sitemap oder hebe noindex auf.',
    'Remove the URL from the sitemap or lift noindex.',
  ],
  sitemap_canonical: ['Nicht kanonische URL in der Sitemap', 'Non-canonical URL in the sitemap'],
  fix_sitemap_canonical: [
    'Trage in der Sitemap die kanonische URL ein.',
    'List the canonical URL in the sitemap.',
  ],
  html_large: ['Großes HTML-Dokument', 'Large HTML document'],
  fix_html_large: [
    'Entferne eingebettete Daten, Inline-Skripte und überflüssiges Markup oder teile die Seite auf.',
    'Remove embedded data, inline scripts and needless markup or split the page.',
  ],
  link_broken: ['Interne Links auf Fehlerseiten', 'Internal links to error pages'],
  fix_link_broken: [
    'Verlinke ein erreichbares Ziel oder stelle die Seite wieder her.',
    'Link to a reachable target or restore the page.',
  ],
  link_redirect: ['Interne Links auf Weiterleitungen', 'Internal links to redirects'],
  fix_link_redirect: [
    'Verlinke direkt das endgültige Ziel der Weiterleitung.',
    'Link directly to the final target of the redirect.',
  ],
  link_noindex: ['Interne Links auf noindex-Seiten', 'Internal links to noindex pages'],
  fix_link_noindex: [
    'Entferne den Link oder verlinke eine indexierbare Seite, falls noindex beabsichtigt ist.',
    'Remove the link or link an indexable page if noindex is intended.',
  ],
  link_canonical: ['Interne Links auf nicht kanonische URLs', 'Internal links to non-canonical URLs'],
  fix_link_canonical: [
    'Verlinke die kanonische URL der Zielseite.',
    'Link the canonical URL of the target page.',
  ],
  link_nofollow: ['Interne Links mit nofollow', 'Internal links with nofollow'],
  fix_link_nofollow: [
    'Entferne nofollow von internen Links, deren Ziel gefunden werden soll.',
    'Remove nofollow from internal links whose target should be found.',
  ],
  anchor_empty: ['Interne Links ohne Ankertext', 'Internal links without anchor text'],
  fix_anchor_empty: [
    'Gib dem Link einen sichtbaren Text oder einen Bildtext, der das Ziel nennt.',
    'Give the link visible text or image text that names the target.',
  ],
  anchor_generic: ['Nichtssagender Ankertext', 'Generic anchor text'],
  fix_anchor_generic: [
    'Ersetze den Text durch eine Beschreibung des Ziels.',
    'Replace the text with a description of the target.',
  ],
  anchor_conflict: [
    'Gleicher Ankertext für verschiedene Ziele',
    'Same anchor text for different targets',
  ],
  fix_anchor_conflict: [
    'Formuliere für jedes Ziel einen eigenen Ankertext.',
    'Write a distinct anchor text for each target.',
  ],
  link_body_missing: ['Keine internen Links im Fließtext', 'No internal links in the body text'],
  fix_link_body_missing: [
    'Verlinke im Fließtext passende Seiten zum Thema.',
    'Link related pages from the body text.',
  ],
  links_orphan: ['Seite ohne eingehende interne Links', 'Page without incoming internal links'],
  fix_links_orphan: [
    'Verlinke die Seite aus passenden Inhalten oder Menüs, oder entferne sie, falls sie nicht mehr gebraucht wird.',
    'Link the page from related content or menus, or remove it if it is no longer needed.',
  ],
  links_weak: ['Schwach verlinkte Seite', 'Weakly linked page'],
  fix_links_weak: [
    'Verlinke die Seite aus weiteren thematisch passenden Seiten.',
    'Link the page from more related pages.',
  ],
  image_unsized: ['Bilder ohne feste Maße', 'Images without fixed dimensions'],
  fix_image_unsized: [
    'Gib jedem Bild width und height im HTML an.',
    'Set width and height for each image in the HTML.',
  ],
  mixed_content: ['Gemischte Inhalte über HTTP', 'Mixed content over HTTP'],
  fix_mixed_content: ['Binde alle Dateien über https:// ein.', 'Load all files over https://.'],
  form_insecure: ['Formular sendet über HTTP', 'Form submits over HTTP'],
  fix_form_insecure: ['Stelle das Formularziel auf https:// um.', 'Change the form target to https://.'],
  link_script: ['Links mit Skript-Adresse', 'Links with a script address'],
  fix_link_script: [
    'Nutze für Navigation echte Adressen und für Aktionen Schaltflächen.',
    'Use real addresses for navigation and buttons for actions.',
  ],
  structured_fields: [
    'Pflichtfelder strukturierter Daten fehlen',
    'Required structured data fields missing',
  ],
  fix_structured_fields: [
    'Ergänze die fehlenden Pflichtfelder im JSON-LD.',
    'Add the missing required fields to the JSON-LD.',
  ],
  structured_untyped: ['Strukturierte Daten ohne Typ', 'Structured data without type'],
  fix_structured_untyped: [
    'Gib jedem JSON-LD-Block einen passenden @type.',
    'Give each JSON-LD block a suitable @type.',
  ],
  hsts_missing: ['HSTS fehlt', 'HSTS missing'],
  fix_hsts_missing: [
    'Sende Strict-Transport-Security mit einem max-age von mindestens sechs Monaten, damit Browser nur noch https:// nutzen.',
    'Send Strict-Transport-Security with a max-age of at least six months, so browsers only use https://.',
  ],
  security_headers: ['Sicherheits-Header fehlen', 'Security headers missing'],
  fix_security_headers: [
    'Ergänze am Server oder CDN Content-Security-Policy, X-Frame-Options oder frame-ancestors, X-Content-Type-Options: nosniff und Referrer-Policy.',
    'Add Content-Security-Policy, X-Frame-Options or frame-ancestors, X-Content-Type-Options: nosniff and Referrer-Policy at the server or CDN.',
  ],
  response_slow: ['Langsame Serverantwort', 'Slow server response'],
  fix_response_slow: [
    'Prüfe Caching, Serverlast und langsame Datenbankabfragen.',
    'Check caching, the server load and slow database queries.',
  ],
  response_very_slow: ['Sehr langsame Serverantwort', 'Very slow server response'],
  fix_response_very_slow: [
    'Cache die Seite oder beschleunige den Server, bevor du andere Performance-Arbeit angehst.',
    'Cache the page or speed up the server before other performance work.',
  ],
  viewport_missing: ['Viewport fehlt', 'Viewport missing'],
  fix_viewport_missing: [
    'Ergänze im Head das Meta-Tag viewport mit width=device-width, initial-scale=1.',
    'Add the viewport meta tag with width=device-width, initial-scale=1 to the head.',
  ],
  sitemap_missing: ['Nicht in der Sitemap', 'Not in the sitemap'],
  fix_sitemap_missing: [
    'Nimm die Seite in die XML-Sitemap auf oder setze sie auf noindex, wenn sie nicht gefunden werden soll.',
    'Add the page to the XML sitemap, or set it to noindex if it should not be found.',
  ],
  links_dead_end: ['Keine Links auf andere Seiten', 'No links to other pages'],
  fix_links_dead_end: [
    'Verlinke von dieser Seite auf passende Seiten, mindestens auf eine übergeordnete oder Übersichtsseite.',
    'Link from this page to related pages, at least to a parent or overview page.',
  ],
  content_short: ['Wenig Text', 'Little text'],
  fix_content_short: [
    'Prüfe, ob die Seite ihre Frage beantwortet. Ergänze hilfreichen Text oder fasse sie mit einer passenden Seite zusammen.',
    'Check whether the page answers its question. Add helpful text or merge it with a related page.',
  ],
  content_script_only: ['Text nur mit JavaScript', 'Text only with JavaScript'],
  fix_content_script_only: [
    'Liefere den Haupttext im HTML aus, etwa per serverseitigem Rendern, damit Suchmaschinen ihn ohne Skripte sehen.',
    'Deliver the main text in the HTML, for example with server-side rendering, so search engines see it without scripts.',
  ],
  external_link_broken: ['Defekter externer Link', 'Broken external link'],
  fix_external_link_broken: [
    'Ersetze den Link durch eine funktionierende Adresse oder entferne ihn.',
    'Replace the link with a working address or remove it.',
  ],
  external_link_redirect: ['Externer Link leitet dauerhaft um', 'External link redirects permanently'],
  fix_external_link_redirect: [
    'Verlinke direkt auf die Zieladresse der Umleitung.',
    'Link straight to the address the redirect leads to.',
  ],
  external_link_insecure: ['Externer Link über HTTP', 'External link over HTTP'],
  fix_external_link_insecure: [
    'Verlinke die HTTPS-Adresse, wenn die andere Website sie anbietet.',
    'Link to the HTTPS address when the other website offers one.',
  ],
  external_anchor_empty: ['Externer Link ohne Beschriftung', 'External link without a label'],
  fix_external_anchor_empty: [
    'Gib dem Link sichtbaren Text oder ein aria-label, das das Ziel benennt.',
    'Give the link visible text or an aria-label that names the destination.',
  ],
  link_environment: [
    'Link auf Entwicklungs- oder privaten Host',
    'Link to a development or private host',
  ],
  fix_link_environment: [
    'Ersetze diese Links durch die öffentliche Adresse.',
    'Replace these links with the public address.',
  ],
  link_redirect_broken: ['Link auf defekte Weiterleitung', 'Link to a broken redirect'],
  fix_link_redirect_broken: [
    'Repariere die Weiterleitung oder verlinke direkt die endgültige Seite.',
    'Fix the redirect or link straight to the final page.',
  ],
  link_self: ['Inhaltslink auf die Seite selbst', 'Content link to the page itself'],
  fix_link_self: [
    'Entferne den Link oder verlinke eine passende andere Seite.',
    'Remove the link or point it to a related page.',
  ],
  links_navigation_only: ['Nur über die Navigation verlinkt', 'Linked only from navigation'],
  fix_links_navigation_only: [
    'Verlinke die Seite aus dem Text passender Seiten.',
    'Link to the page from the text of related pages.',
  ],
  depth_high: ['Viele Klicks von der Startseite', 'Many clicks from the homepage'],
  fix_depth_high: [
    'Verlinke die Seite aus einer Übersicht oder einer Seite näher an der Startseite.',
    'Link the page from an overview or a page closer to the homepage.',
  ],
  sitemap_redirect: ['Sitemap nennt eine umleitende URL', 'Sitemap lists a redirecting URL'],
  fix_sitemap_redirect: [
    'Trage statt der umleitenden URL diese Seite in die Sitemap ein.',
    'List this page in the sitemap instead of the redirecting URL.',
  ],
  sitemap_error: ['Sitemap nennt fehlerhafte URLs', 'Sitemap lists URLs with errors'],
  fix_sitemap_error: [
    'Entferne die fehlerhaften URLs aus der Sitemap oder stelle die Seiten wieder her.',
    'Remove the faulty URLs from the sitemap or restore the pages.',
  ],
  sitemap_blocked: [
    'Sitemap nennt durch robots.txt gesperrte URLs',
    'Sitemap lists URLs blocked by robots.txt',
  ],
  fix_sitemap_blocked: [
    'Entferne die gesperrten URLs aus der Sitemap oder gib sie in robots.txt frei.',
    'Remove the blocked URLs from the sitemap or allow them in robots.txt.',
  ],
  sitemap_unreadable: ['Sitemap-Datei nicht lesbar', 'Sitemap file cannot be read'],
  fix_sitemap_unreadable: [
    'Mache die Sitemap-Dateien erreichbar und liefere gültiges XML nach sitemaps.org.',
    'Make the sitemap files reachable and serve valid XML per sitemaps.org.',
  ],
  hreflang_duplicate: ['Sprachcode mit mehreren URLs', 'Language code with several URLs'],
  fix_hreflang_duplicate: [
    'Gib jedem Sprachcode genau eine alternative URL.',
    'Give each language code exactly one alternate URL.',
  ],
  hreflang_default: ['Sprachversionen ohne x-default', 'Language versions without x-default'],
  fix_hreflang_default: [
    'Ergänze eine hreflang-Angabe x-default, etwa für die Sprachauswahl oder die Hauptsprache.',
    'Add an x-default hreflang annotation, for example for the language picker or the main language.',
  ],
  hreflang_canonical: [
    'Sprachversion zeigt auf eine kanonisierte Seite',
    'Language version points to a canonicalized page',
  ],
  fix_hreflang_canonical: [
    'Verweise in hreflang auf die kanonische URL jeder Sprachversion.',
    'Point hreflang to the canonical URL of each language version.',
  ],
  dom_large: ['Sehr großes Dokument', 'Very large document'],
  fix_dom_large: [
    'Reduziere die Zahl der HTML-Elemente, etwa durch seitenweises Laden langer Listen.',
    'Reduce the number of HTML elements, for example by loading long lists in pages.',
  ],
  rendered_content_delta: [
    'Hauptinhalt erst nach JavaScript',
    'Main content appears only after JavaScript',
  ],
  fix_rendered_content_delta: [
    'Liefere Haupttext und H1 schon im HTML aus, etwa mit serverseitigem Rendern oder statischer Erzeugung.',
    'Deliver the main text and the H1 in the HTML response, for example with server-side rendering or static generation.',
  ],
  rendered_metadata_delta: [
    'JavaScript ändert Titel, Canonical oder Robots',
    'JavaScript changes title, canonical or robots',
  ],
  fix_rendered_metadata_delta: [
    'Liefere Titel, Canonical und Robots-Angabe endgültig im HTML aus und lass Skripte sie nicht ändern.',
    'Send the final title, canonical link and robots directive in the HTML response and keep scripts from changing them.',
  ],
  rendered_links_delta: [
    'Interne Links erst nach JavaScript',
    'Internal links appear only after JavaScript',
  ],
  fix_rendered_links_delta: [
    "Gib Navigation und Inhaltslinks als '<a href>'-Elemente schon im HTML aus.",
    "Render navigation and content links as '<a href>' elements in the HTML response.",
  ],
  render_script_error: ['Skriptfehler beim Rendern', 'Script errors while rendering'],
  fix_render_script_error: [
    'Behebe die Skriptfehler und Hydrationswarnungen, damit die Seite ohne Interaktion vollständig rendert.',
    'Fix the uncaught errors and hydration warnings so the page renders completely without user interaction.',
  ],
  render_resource_blocked: ['robots.txt sperrt nötige Skripte', 'robots.txt blocks required scripts'],
  fix_render_resource_blocked: [
    'Erlaube Crawlern in robots.txt den Abruf der JavaScript-Dateien der Website.',
    'Allow crawlers to fetch the JavaScript files of the website in robots.txt.',
  ],
  http_redirect_missing: [
    'HTTP-Adresse ohne Umleitung auf HTTPS',
    'HTTP address without redirect to HTTPS',
  ],
  fix_http_redirect_missing: [
    'Leite jede http://-Adresse dauerhaft (301 oder 308) auf dieselbe Seite mit https:// um.',
    'Redirect every http:// address permanently (301 or 308) to the same page over https://.',
  ],
  http_redirect_temporary: [
    'Nur vorübergehende Umleitung auf HTTPS',
    'Only a temporary redirect to HTTPS',
  ],
  fix_http_redirect_temporary: [
    'Stelle die Umleitung von http:// auf https:// auf ein dauerhaftes 301 oder 308 um.',
    'Change the redirect from http:// to https:// to a permanent 301 or 308.',
  ],
  link_http_internal: ['Interne Links über HTTP', 'Internal links over HTTP'],
  fix_link_http_internal: [
    'Verlinke eigene Seiten mit https:// oder mit relativen Adressen.',
    'Link pages of your own website with https:// or with relative addresses.',
  ],
  device_content_delta: ['Mobilfassung zeigt weniger Inhalt', 'Mobile version shows less content'],
  fix_device_content_delta: [
    'Zeige auf dem Smartphone denselben Hauptinhalt wie am Desktop. Einklappen ist erlaubt, Weglassen nicht.',
    'Show the same main content on phones as on desktop. Collapsing is fine, leaving it out is not.',
  ],
  device_metadata_delta: [
    'Metadaten mobil und Desktop verschieden',
    'Metadata differs on mobile and desktop',
  ],
  fix_device_metadata_delta: [
    'Liefere Titel, Beschreibung, robots und canonical für beide Geräte gleich aus.',
    'Serve the same title, description, robots and canonical to both devices.',
  ],
  device_structured_missing: ['Strukturierte Daten fehlen mobil', 'Structured data missing on mobile'],
  fix_device_structured_missing: [
    'Gib die strukturierten Daten auch in der Mobilfassung aus.',
    'Output the structured data in the mobile version too.',
  ],
  device_links_missing: ['Interne Links fehlen mobil', 'Internal links missing on mobile'],
  fix_device_links_missing: [
    'Verlinke wichtige Seiten auch in der Mobilfassung, etwa im Menü oder im Inhalt.',
    'Link important pages in the mobile version too, for example in the menu or the content.',
  ],
  mobile_alternate_invalid: [
    'Mobile Adresse ohne Verweis',
    'Separate mobile address without annotation',
  ],
  fix_mobile_alternate_invalid: [
    'Ergänze auf der Desktopseite link rel=alternate mit media auf die mobile Adresse und dort ein canonical zurück, oder nutze eine responsive Seite.',
    'Add link rel=alternate with media to the mobile address on the desktop page and a canonical back there, or use one responsive page.',
  ],
  viewport_fixed: ['Viewport ohne Gerätebreite', 'Viewport without device width'],
  fix_viewport_fixed: [
    'Setze im Viewport-Tag content auf width=device-width, initial-scale=1.',
    'Set the content of the viewport tag to width=device-width, initial-scale=1.',
  ],
} as const satisfies Record<string, readonly [de: string, en: string]>
