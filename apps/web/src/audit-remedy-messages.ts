export const auditRemedyMessages = {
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
    "Gib Navigation und Inhaltslinks als '<a href>'-Elemente schon im HTML aus.",
    "Render navigation and content links as '<a href>' elements in the HTML response.",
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
} satisfies Record<string, readonly [string, string]>
