export const firstAuditMessages = {
  faWrongPath: [
    'Die geprüfte Seite {path} fehlt. Wähle den ursprünglichen Pfad aus, damit der Befund nachgeprüft werden kann.',
    'The original page {path} is missing. Include it to recheck this finding.',
  ],
  faCompleteRequired: [
    'Der ursprüngliche Lauf war vollständig. Wähle den gesamten zugehörigen Export. Eine Teilprüfung wäre mit dem Vorher-Beleg nicht vergleichbar.',
    'The original run was complete. Choose its full export. A subset cannot be compared with the original evidence.',
  ],
  faPartialRetention: [
    'Nur der letzte unvollständige Lauf behält seine URL-Details. Gespeicherte Arbeitspakete behalten eigene Belege.',
    'Only the latest partial audit keeps URL details. Saved work items retain separate evidence.',
  ],

  faChooseFirst: ['Pfade vor dem Einlesen auswählen', 'Choose paths before reading files'],
  faEditChoice: ['Seitenauswahl ändern', 'Change page selection'],
  faChoosePages: ['Seiten im Export', 'Pages in this export'],
  faInclude: ['Einschließen', 'Include'],
  faExclude: ['Ausschließen', 'Exclude'],
  faPatternHint: [
    'Trenne Pfade mit Kommas. /shop/* erfasst alle Seiten unter /shop/. Ausschlüsse haben Vorrang. Die Startseite bleibt ausgewählt.',
    'Separate paths with commas. /shop/* matches all pages under /shop/. Exclusions take priority. The homepage stays selected.',
  ],
  faPatternError: [
    'Beginne jeden Pfad mit /. Ein Stern ist nur am Ende erlaubt.',
    'Start each path with /. A star is only allowed at the end.',
  ],
  faPathCount: [
    '{selected, number} von {count, number} HTML-Seiten · Grenze {limit, number}',
    '{selected, number} of {count, number} HTML pages · limit {limit, number}',
  ],
  faAllMatches: ['Alle Treffer', 'All matches'],
  faOnlyHome: ['Nur Startseite', 'Homepage only'],
  faNoMatch: [
    'Kein weiterer Pfad passt. Nur die Startseite bleibt ausgewählt.',
    'No other path matches. Only the homepage stays selected.',
  ],
  faApply: ['Auswahl prüfen', 'Check selection'],
  faRangeError: [
    'Wähle höchstens {limit, number} Seiten einschließlich der Startseite.',
    'Select up to {limit, number} pages including the homepage.',
  ],
  faPartial: [
    'Dieser Lauf prüft eine Auswahl. Andere Seiten bleiben ungeprüft und der Lauf gilt als unvollständig.',
    'This run covers a selection. Other pages stay unchecked and the run is marked as partial.',
  ],
  faScopeHome: ['Startseite · /', 'Homepage · /'],
  faRulesReset: [
    'Bei Änderungen an den Pfaden sind alle passenden Seiten wieder ausgewählt.',
    'Changing the patterns selects all matching pages again.',
  ],

  faFirst: ['Erste Prüfung', 'First audit'],
  faOpen: ['Erste Prüfung · {source} für {domain}', 'First audit · {source} for {domain}'],
  faDomain: ['Domain für die Prüfung · {domain}', 'Audit domain · {domain}'],
  faBareDomain: [
    'Gib nur den Domainnamen ein. Lass Protokoll, Port und Pfad weg.',
    'Enter the domain name only. Omit the protocol, port and path.',
  ],
  faExport: ['Eigener HTML-Export', 'Your HTML export'],
  faPublic: ['Öffentliche Website über HTTPS', 'Public site over HTTPS'],
  faPublicSetup: ['HTTPS einrichten', 'Set up HTTPS'],
  faPublicOpen: ['HTTPS-Freigabe', 'HTTPS approval'],
  faPublicStart: ['Website über HTTPS prüfen', 'Audit site over HTTPS'],
  faPlanCreate: ['HTTPS-Prüfungen planen', 'Schedule HTTPS audits'],
  faPlanOpen: ['HTTPS-Prüfplan', 'HTTPS schedule'],
  faPlanStop: ['Prüfplan stoppen', 'Stop schedule'],
  faPlanHourly: ['Stündlich', 'Hourly'],
  faPlanDaily: ['Täglich', 'Daily'],
  faPlanWeekly: ['Wöchentlich', 'Weekly'],
  faPlanFirst: ['Erster Termin in UTC', 'First audit in UTC'],
  faPlanRuns: ['Anzahl Prüfungen', 'Number of audits'],
  faPlanLast: ['Letzter Termin am {date}', 'Last audit on {date}'],
  faPlanDue: ['Geplant', 'Scheduled'],
  faPlanChecking: ['Inhaberschaft wird geprüft', 'Checking ownership'],
  faPlanMissed: ['Termin verpasst', 'Missed'],
  faPlanStopped: ['Gestoppt', 'Stopped'],
  faPlanLimit: [
    'Ein Limit ist erreicht oder eine Prüfung läuft noch.',
    'A limit was reached or an audit was still running.',
  ],
  faPlanDenied: [
    'Der Inhabernachweis war ungültig. Die Freigabe wurde widerrufen.',
    'The ownership check failed. Approval was revoked.',
  ],
  faPlanUnavailable: ['Der Nachweis war nicht erreichbar.', 'The ownership check was unavailable.'],
  faPlanTimeout: ['Die Zeit für den Nachweis ist abgelaufen.', 'The ownership check timed out.'],
  faPlanRecheck: [
    'Für eine Nachprüfung brauchst du eine Einzelfreigabe.',
    'A recheck requires a single-run approval.',
  ],
  faPlanWindow: [
    'Wähle einen künftigen Beginn und eine Anzahl, bei der der letzte Termin mindestens fünf Minuten vor Ablauf liegt.',
    'Choose a future start and a number of audits that leaves at least five minutes before approval expires.',
  ],
  faPlanTerms: [
    'Vor jedem Termin prüfen wir den Inhabernachweis erneut. Die Serie läuft auch nach der Abmeldung weiter. Nach fünf Minuten verfällt ein verpasster Termin. Der Widerruf stoppt die gesamte Serie.',
    'We verify ownership before each audit. The schedule continues after sign-out. Missed slots expire after five minutes. Revocation stops the entire series.',
  ],
  faPlanConfirm: [
    'Ich bin Inhaber dieser Website und erlaube die öffentlichen Abrufe für alle hier geplanten Termine.',
    'I own this site and authorize public requests for all audits in this schedule.',
  ],
  faPlanGuide: [
    'Für wiederkehrende Prüfungen wähle mit {option} einen Rhythmus. Die Freigabe gilt stündlich bis zu einem Tag, täglich bis zu sieben Tage und wöchentlich bis zu 28 Tage. Bestätige danach die Termine hier.',
    'For recurring audits, use {option} to choose a frequency. Hourly, daily and weekly approvals last up to 1, 7 and 28 days respectively. Then confirm the schedule here.',
  ],
  faPlanScopeHint: [
    'Gilt unverändert für jeden Termin dieser Serie. Profile und Einzelprüfungen ändern ihn nicht. Ein Pfad pro Zeile, höchstens {include} zum Einschließen und {exclude} zum Auslassen. Unterseiten und Weiterleitungen zählen mit. Die Startseite prüfen wir immer. Ausschlüsse gelten auch für Skripte und Sitemaps.',
    'Applies unchanged to every audit in this schedule. Profiles and single runs do not change it. Enter one path per line, up to {include} to include and {exclude} to skip. Subpaths and redirects count. We always check the homepage. Exclusions also apply to scripts and sitemaps.',
  ],
  faPlanImpact: [
    '{runs, plural, one {# Termin} other {# Termine}} mit je höchstens {pages, plural, one {# Seite} other {# Seiten}}, insgesamt höchstens {total, plural, one {# Seite} other {# Seiten}}. Seitenlimit, Pfade und Sitemap gelten für jeden Termin gleich und lassen sich nach dem Speichern nicht mehr ändern.',
    '{runs, plural, one {# audit} other {# audits}} of up to {pages, plural, one {# page} other {# pages}} each, up to {total, plural, one {# page} other {# pages}} in total. The page limit, paths and sitemap apply equally to every audit and cannot be changed after saving.',
  ],
  faPlanPages: ['Seitenlimit je Termin', 'Page limit per audit'],
  faPlanSitemap: ['Sitemap', 'Sitemap'],
  faPlanSitemapOn: ['Bei Bedarf ergänzen', 'Use if needed'],
  faPlanSitemapOff: ['Nicht verwenden', 'Not used'],
  faPublicImport: ['HTML-Export prüfen', 'Audit HTML export'],
  faPublicOwner: ['Eigentumsnachweis', 'Ownership check'],
  faPublicUntil: ['Freigabe gültig bis', 'Approved until'],
  faPublicInfo: [
    'Wir prüfen zuerst in der Google Search Console, ob du als Inhaber eingetragen bist. Dann liest der isolierte Dienst die robots.txt und das öffentliche HTML dieser Website.',
    'We first check that Google Search Console lists you as an owner. The isolated service then reads robots.txt and public HTML from this site.',
  ],
  faPublicRender: [
    'JavaScript auf höchstens {limit, plural, one {# Seite} other {# Seiten}} ausführen',
    'Run JavaScript on up to {limit, plural, one {# page} other {# pages}}',
  ],
  faScope: ['Klicktiefe und Pfade', 'Click depth and paths'],
  faDepth: ['Maximale Klicktiefe', 'Maximum click depth'],
  faDepthAny: ['Bis zum Seitenlimit', 'Up to the page limit'],
  faDepthHint: [
    'Die Startseite zählt als Tiefe 0. Direkte Links und Einträge aus der Sitemap beginnen bei 1. Das Seitenlimit bleibt gleich.',
    'The homepage is at depth 0. Direct links and sitemap entries start at 1. The page limit stays the same.',
  ],
  faScopeHint: [
    'Nur für diesen Lauf. Ein Pfad pro Zeile, höchstens {include} zum Einschließen und {exclude} zum Auslassen. Unterseiten und Weiterleitungen zählen mit. Die Startseite prüfen wir immer. Ausschlüsse gelten auch für Skripte und Sitemaps.',
    'For this run only. Enter one path per line, up to {include} to include and {exclude} to skip. Subpaths and redirects count. We always check the homepage. Exclusions also apply to scripts and sitemaps.',
  ],
  faScopeInclude: ['Nur Seiten unter diesen Pfaden', 'Only pages under these paths'],
  faScopeExclude: ['Diese Pfade auslassen', 'Skip these paths'],
  faScopeInvalid: [
    'Prüfe deine Eingaben. Verwende bis zu {include} einzuschließende und {exclude} auszulassende kurze öffentliche Pfade wie /blog ohne Domain, Parameter oder Platzhalter.',
    'Check your entries. Use up to {include} paths to include and {exclude} to skip, each short and public, such as /blog, without a domain, parameters or wildcards.',
  ],
  faScopeSummary: [
    '{depth, plural, =0 {Bis zum Seitenlimit} other {Klicktiefe #}} · {included, plural, =0 {Alle Pfade} one {Ein Pfad} other {# Pfade}} · {excluded} ausgeschlossen',
    '{depth, plural, =0 {Up to the page limit} other {Depth #}} · {included, plural, =0 {All paths} one {One path} other {# paths}} · {excluded} excluded',
  ],
  faScoped: ['Eingegrenzt', 'Restricted scope'],
  faScopedNote: [
    'Diese Prüfung umfasst nur die ausgewählten Seiten. Für andere Seiten lässt sich daraus kein Befund ableiten.',
    'This audit covers only the selected pages. No conclusions can be drawn about other pages.',
  ],
  faSitemap: ['Bei Bedarf Seiten aus /sitemap.xml ergänzen', 'Use pages from /sitemap.xml if needed'],
  faSitemapInfo: [
    'Wenn die Startseite zu wenige interne Links enthält, lesen wir die Sitemap und bis zu zwei darin genannte XML-Dateien derselben Website. Das Seitenlimit bleibt gleich.',
    'If the homepage has too few internal links, we read the sitemap and up to two XML files it lists on this site. The page limit stays the same.',
  ],
  faCrawlMode: ['Seiten finden über', 'Find pages through'],
  faCrawlLinks: ['Interne Links', 'Internal links'],
  faCrawlSitemap: ['Nur die Sitemap', 'Sitemap only'],
  faCrawlList: ['Eigene URL-Liste', 'Your own URL list'],
  faCrawlLinksHint: [
    'Wir folgen internen Links ab der Startseite. Bremst die Website stark, prüfen wir langsamer, dann nur noch Sitemap-Seiten, und nennen den Grund für fehlende Seiten.',
    'We follow internal links from the homepage. If the site slows us down, we check more slowly, then only sitemap pages, and name the reason for any missing pages.',
  ],
  faCrawlSitemapHint: [
    'Wir prüfen nur Seiten aus /sitemap.xml und bis zu zwei darin genannten XML-Dateien dieser Website, ohne Links zu folgen. Gut für Websites, die schnelle Abrufe begrenzen.',
    'We check only pages from /sitemap.xml and up to two XML files it lists on this site, without following links. Useful for sites that limit fast requests.',
  ],
  faCrawlListHint: [
    'Eine URL oder ein Pfad pro Zeile, höchstens {limit}. Nur Adressen dieser Website. Wir prüfen genau diese Seiten und folgen keinen Links.',
    'One URL or path per line, up to {limit}. Only addresses on this site. We check exactly these pages and follow no links.',
  ],
  faCrawlUrls: ['URLs oder Pfade', 'URLs or paths'],
  faCrawlInvalid: [
    'Prüfe die Liste. Erlaubt sind bis zu {limit} verschiedene Adressen dieser Website ohne Anker, als volle URL oder als Pfad wie /kontakt.',
    'Check the list. Use up to {limit} different addresses on this site without anchors, as a full URL or a path such as /contact.',
  ],
  faPublicRenderOn: ['HTML und JavaScript', 'HTML and JavaScript'],
  faPublicRenderInfo: [
    'Pro Seite führen wir bis zu vier JavaScript-Dateien derselben Website isoliert und ohne zusätzliche Gebühren aus. Bei einem Ausfall erhältst du ein HTML-Teilergebnis mit einem Hinweis auf die unvollständige Abdeckung.',
    'We run up to four JavaScript files from the same site per page in isolation at no extra charge. If rendering fails, you get a partial HTML result marked as incomplete.',
  ],
  faPublicRenderUnavailable: [
    'Diese Nachprüfung erfordert JavaScript. Bitte den Betreiber, das Rendering und einen einzelnen HTTPS-Abruf freizugeben.',
    'This recheck requires JavaScript. Ask the operator to enable rendering and approve a single HTTPS audit.',
  ],
  faPublicRenderConfirm: [
    'Ich bin Inhaber dieser Website und erlaube den öffentlichen Abruf und die Ausführung von JavaScript für diese Prüfung.',
    'I own this site and authorize public access and JavaScript execution for this audit.',
  ],
  faPublicConfirm: [
    'Ich bin Inhaber dieser Website und erlaube den öffentlichen Abruf für diese Prüfung.',
    'I own this site and authorize public access for this audit.',
  ],
  faAssets: ['Ressourcenstatus prüfen', 'Check resource status'],
  faAssetsTitle: ['Ressourcenstatus', 'Resource status'],
  faAssetsOff: ['Nicht ausgewählt', 'Not selected'],
  faAssetsPreview: [
    '{limit, plural, one {Bis zu # zusätzlicher Dateiabruf} other {Bis zu # zusätzliche Dateiabrufe}} · 0 €',
    '{limit, plural, one {Up to # additional file request} other {Up to # additional file requests}} · €0',
  ],
  faAssetsInfo: [
    'Nur für diesen Lauf prüfen wir für bis zu {limit} ausgewählte lokale Bild-, CSS- und JavaScript-Pfade dieser Website den HTTP-Status mit je einem GET-Abruf. Weiterleitungen verfolgen wir nicht und Inhalte speichern wir nicht. Dafür können zusätzliche Abgleiche mit der robots.txt nötig sein. Es werden keine Fremdanbieter genutzt und nichts gekauft.',
    'For this run only, we check the HTTP status of up to {limit} selected local image, CSS and JavaScript paths on this site with one GET request each. We do not follow redirects or store contents. This may require additional robots.txt checks. No third-party services or purchases are involved.',
  ],
  faAssetsConfirm: [
    'Ich bin Inhaber dieser Website und erlaube den öffentlichen Abruf und bis zu {limit} zusätzliche Dateiabrufe für diese Prüfung.',
    'I own this site and authorize public access and up to {limit} additional file requests for this audit.',
  ],
  faAssetRedirect: ['Weiterleitung, nicht verfolgt', 'Redirect, not followed'],
  faAssetRestricted: ['Zugang beschränkt', 'Access restricted'],
  faAssetError: ['Fehlerantwort', 'Error response'],
  faAssetUnmeasured: ['Status nicht messbar', 'Status not measurable'],
  faAssetNote: [
    'Die Prüfung erfasst den HTTP-Status und folgt keinen Weiterleitungen. Dateiinhalte werden weder gespeichert noch geprüft. Bei „Status nicht messbar“ bleibt offen, ob die Datei erreichbar ist.',
    'The check records the HTTP status without following redirects. File contents are neither stored nor inspected. “Status not measurable” means that file availability remains unknown.',
  ],
  faPublicGuide: [
    'Gib deine Website über den Betreiberbefehl frei und richte den isolierten Abrufdienst ein. Für einzelne Prüfungen gilt die Freigabe bis zu 24 Stunden. Als Nachweis dient eine Prüfdatei oder dein eigenes Search-Console-Konto für die genaue Domain oder HTTPS-Startseite.',
    'Approve your site with the operator command and configure the isolated service. Single-run approvals last up to 24 hours. Prove control with a verification file or your own Search Console account for the exact domain or HTTPS root.',
  ],
  faPublicFileSetup: [
    'Ohne Google erzeugt der Zusatz {option} eine Prüfdatei. Veröffentliche sie unverändert im Stammverzeichnis dieser Website.',
    'To continue without Google, add {option} to generate a verification file. Publish it unchanged at the root of this site.',
  ],
  faPublicFileInfo: [
    'Der isolierte Dienst prüft zuerst die robots.txt und die angegebene Datei. Nur wenn ihr Inhalt mit der aktuellen Freigabe übereinstimmt, liest er das öffentliche HTML.',
    'The isolated service first checks robots.txt and the file shown above. Only a match with the current approval allows it to read the public HTML.',
  ],
  faPublicFileDenied: [
    'Prüfe die freigegebene Datei und die aktuelle Freigabe. Es wurde keine neue Prüfung gestartet.',
    'Check the verification file and the current approval. No new audit was started.',
  ],
  faPublicConnect: ['Search Console öffnen', 'Open Search Console'],
  faPublicCommand: ['Betreiberbefehl', 'Operator command'],
  faPublicOffline: [
    'Der isolierte Dienst ist für diese Freigabe nicht bereit. Prüfe sein Profil und die Netzwerkfreigabe.',
    'The isolated service is not ready for this approval. Check its profile and network policy.',
  ],
  faPublicExpired: ['Die Freigabe ist abgelaufen.', 'Approval has expired.'],
  faPublicBlocked: [
    'Die Berechtigungen haben sich geändert. Prüfe die Verbindung und erteile eine neue Freigabe.',
    'Permissions have changed. Check the connection and issue a new approval.',
  ],
  faPublicRevoke: ['HTTPS-Freigabe widerrufen', 'Revoke HTTPS approval'],
  faPublicRevokeHint: [
    'Weitere Abrufe werden gestoppt. Laufende Prüfungen liefern keinen neuen Bericht. Bereits gespeicherte Ergebnisse bleiben erhalten.',
    'Further requests will stop. Running audits cannot publish a new report. Saved results are retained.',
  ],
  faPublicRevoked: ['Die Freigabe wurde widerrufen.', 'Approval was revoked.'],
  faPublicDenied: [
    'Prüfe deine Inhaberrechte in der Search Console und die aktuelle Freigabe. Es wurde keine neue Prüfung gestartet.',
    'Check your ownership in Search Console and the current approval. No new audit was started.',
  ],
  faHttp: ['Isolierte HTTP-Vorschau', 'Isolated HTTP preview'],
  faUnavailable: ['HTTP-Vorschau nicht verfügbar', 'HTTP preview unavailable'],
  faHttpsUnavailable: ['HTTPS-Labor nicht verfügbar', 'HTTPS lab unavailable'],
  faHttpsDisconnected: [
    'Bitte den Betreiber, die Freigabe für diese Website und das Profil des isolierten Browserdienstes zu prüfen.',
    'Ask the operator to check this site’s approval and the isolated browser profile.',
  ],
  faHttpsInfo: [
    'Die kostenlose Prüfung liest nur HTML von der freigegebenen HTTPS-Testwebsite. Sie zeigt, was im isolierten Labor erreichbar ist.',
    'This free audit reads only HTML from the approved HTTPS test site. It shows what is reachable inside the isolated lab.',
  ],
  faDisconnected: [
    'Der lokale HTML-Export ist nicht verbunden. Bitte den Betreiber, die isolierte Vorschau zu prüfen.',
    'The local HTML export is offline. Ask the operator to check the isolated preview.',
  ],
  faNext: ['Nächste Prüfung', 'Next audit'],
  faFolderMode: ['Exportordner', 'Export folder'],
  faFileMode: ['Einzelne HTML-Datei', 'Single HTML file'],
  faFolder: ['Ordner auswählen', 'Choose folder'],
  faFile: ['HTML-Datei auswählen', 'Choose HTML file'],
  faReading: ['HTML-Dateien werden lokal geprüft …', 'Checking HTML files locally…'],
  faClear: ['Auswahl entfernen', 'Clear selection'],
  faReady: [
    '{count, plural, one {# Seite ausgewählt} other {# Seiten ausgewählt}} · {size}',
    '{count, plural, one {# page selected} other {# pages selected}} · {size}',
  ],
  faIgnored: [
    '{count, plural, one {# weitere Datei ohne .html bleibt lokal.} other {# weitere Dateien ohne .html bleiben lokal.}}',
    '{count, plural, one {# other file without .html stays on this device.} other {# other files without .html stay on this device.}}',
  ],
  faNoHtml: [
    'Keine HTML-Seiten gefunden. Verwende Dateien mit der Endung .html in Kleinbuchstaben.',
    'No HTML pages found. Use files with the lowercase .html extension.',
  ],
  faHomepage: ['die Startseite (/)', 'the homepage (/)'],
  faNoFolder: [
    'Der Browser hat keinen Ordnerpfad übermittelt. Wähle den Exportordner erneut oder wechsle zur einzelnen HTML-Datei.',
    'The browser did not provide a folder path. Select the export folder again or switch to a single HTML file.',
  ],
  faNoHome: [
    'Wähle den Ordner, in dem die index.html deiner Startseite direkt liegt.',
    'Select the folder that directly contains your homepage index.html.',
  ],
  faSingle: [
    'Wähle genau eine .html-Datei für die Startseite.',
    'Choose a single .html file for your homepage.',
  ],
  faTooMany: [
    '{count} HTML-Seiten gefunden. Wähle einen kleineren Export mit höchstens {limit, plural, one {# Seite} other {# Seiten}}.',
    'Found {count} HTML pages. Choose a smaller export with at most {limit, plural, one {# page} other {# pages}}.',
  ],
  faHidden: [
    'Der Ordner enthält versteckte HTML-Dateien oder Unterordner mit einem Punkt am Anfang. Nimm sie aus dem Export.',
    'The folder contains hidden HTML files or subfolders starting with a dot. Remove them from the export.',
  ],
  faSpaces: [
    'Ein Datei- oder Ordnername enthält Leerzeichen. Verwende Seitenpfade ohne Leerzeichen und exportiere erneut.',
    'A file or folder name contains spaces. Use page paths without spaces and export again.',
  ],
  faPath: [
    'Ein Seitenpfad ist ungeeignet. Verwende nur öffentliche Pfade ohne Leerzeichen, Zugangsdaten oder lange Kennungen.',
    'A page path is unsupported. Use only public paths without spaces, credentials or long identifiers.',
  ],
  faDuplicate: [
    'Mehrere Dateien haben denselben Seitenpfad. Behalte je Seite nur eine Datei im Export.',
    'Several files map to the same page path. Keep only one file per page in the export.',
  ],
  faEmpty: [
    'Die HTML-Datei für {path} ist leer. Exportiere die Seite erneut.',
    'The HTML file for {path} is empty. Export the page again.',
  ],
  faLarge: [
    'Die HTML-Datei für {path} ist zu groß. Verkleinere sie auf höchstens 512 KiB.',
    'The HTML file for {path} is too large. Reduce it to 512 KiB or less.',
  ],
  faTotal: [
    'Die Übertragung würde mit den Seitenpfaden und der Kodierung 4 MiB überschreiten. Wähle einen kleineren Export.',
    'The transfer would exceed 4 MiB including paths and encoding. Choose a smaller export.',
  ],
  faRead: [
    'Die Datei für {path} lässt sich nicht mehr öffnen. Prüfe den lokalen Zugriff und wähle sie erneut aus.',
    'The file for {path} is no longer readable. Check local access and select it again.',
  ],
  faEncoding: [
    'Die Datei für {path} enthält ungültige Zeichen. Speichere sie als UTF-8 ohne Nullzeichen.',
    'The file for {path} contains invalid characters. Save it as UTF-8 without null characters.',
  ],
  crNew: ['Neuer Crawl', 'New crawl'],
  crStart: ['Crawl starten', 'Start crawl'],
  crMode: ['Modus', 'Mode'],
  crLinks: ['Website crawlen', 'Crawl website'],
  crSitemap: ['Nur Sitemap', 'Sitemap only'],
  crList: ['URL-Liste', 'URL list'],
  crUpload: ['HTML-Dateien hochladen', 'Upload HTML files'],
  crOwner: ['Inhaber bestätigt', 'Owner confirmed'],
  crOffline: ['Der Abrufdienst ist nicht erreichbar.', 'The fetch service is unavailable.'],
  crNoSite: [
    'Diese Website ist nicht öffentlich über HTTPS erreichbar.',
    'This website is not publicly reachable over HTTPS.',
  ],
  crProgress: ['{checked} / {planned} Seiten', '{checked} / {planned} pages'],
  crRun: ['Lauf {number} · {date}', 'Run {number} · {date}'],
  crRunOlder: ['Älterer Lauf', 'Older run'],
  crRunNumber: ['Lauf {number}', 'Run {number}'],
  crRunPages: [
    '{count, plural, one {# Seite} other {# Seiten}}',
    '{count, plural, one {# page} other {# pages}}',
  ],
  crRunLabel: ['Angezeigter Lauf', 'Displayed run'],
} as const
