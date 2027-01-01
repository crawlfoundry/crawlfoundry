// Findings by weight, their pages with the next step, the structure of a website and the
// comparison of two runs.
export const auditFindingMessages = {
  fdNext: ['Nächster Schritt', 'Next step'],
  fdTask: ['Aufgabe anlegen', 'Create task'],
  fdTaskHint: [
    'Legt eine Aufgabe mit den Seiten und Schritten im Action Center an.',
    'Creates a task with the pages and steps in the Action Center.',
  ],
  fdExport: ['Seiten als CSV exportieren', 'Export pages as CSV'],
  fdPage: ['Seite', 'Page'],
  fdPagesHead: ['Seiten', 'Pages'],
  fdPagesWord: [
    '{count, plural, one {Seite} other {Seiten}}',
    '{count, plural, one {page} other {pages}}',
  ],
  fdPageCount: [
    '{count, plural, one {# Seite} other {# Seiten}}',
    '{count, plural, one {# page} other {# pages}}',
  ],
  fdSeePages: [
    '{count, plural, one {# Seite ansehen} other {# Seiten ansehen}}',
    '{count, plural, one {View # page} other {View # pages}}',
  ],
  fdOfPages: ['Von {count} geprüften Seiten', 'Of {count} checked pages'],
  fdBefore: ['Vorher', 'Before'],
  fdNow: ['Jetzt', 'Now'],
  fdNoWay: ['Kein Weg', 'No path'],
  fdClickCount: [
    '{count, plural, one {# Klick} other {# Klicks}}',
    '{count, plural, one {# click} other {# clicks}}',
  ],
  fdClicksWord: [
    '{count, plural, one {Klick} other {Klicks}}',
    '{count, plural, one {click} other {clicks}}',
  ],
  fdGoogleClicks: ['Google-Klicks', 'Google clicks'],
  fdImpressions: ['Einblendungen', 'Impressions'],
  fdNoClicks: [
    'Ohne Search Console sind keine Google-Klicks bekannt.',
    'Google clicks are unknown without Search Console.',
  ],
  fdOrder: [
    'Fehler stehen vor Warnungen. Danach zählen die Google-Klicks der betroffenen Seiten in 30 Tagen.',
    'Errors come before warnings. After that, Google clicks to the affected pages in 30 days count.',
  ],
  fdOrderPages: [
    'Fehler stehen vor Warnungen. Danach zählen die betroffenen Seiten. Mit der Search Console zählen stattdessen Google-Klicks.',
    'Errors come before warnings. After that, the number of affected pages counts. With Search Console, Google clicks count instead.',
  ],
  fdNone: ['Keine Fehler und keine Warnungen', 'No errors and no warnings'],
  fdNoneText: ['Die geprüften Seiten sind in Ordnung.', 'The checked pages are in good shape.'],
  fdNoneHints: [
    'Offen sind nur Hinweise. Du findest sie unter Befunde.',
    'Only notices are open. You can find them under findings.',
  ],
  fdGone: ['In diesem Lauf nicht gefunden', 'Not found in this run'],
  fdGoneText: [
    'Der Befund ist erledigt oder der Lauf hat nicht alle Seiten geprüft.',
    'The finding is resolved or the run did not check all pages.',
  ],
  fdAffectedPages: ['Betroffene Seiten', 'Affected pages'],
  fdMostPages: [
    'Die Liste zeigt die {count} wichtigsten Seiten.',
    'The list shows the {count} most important pages.',
  ],
  fdName_index: ['Seiten nicht mehr bei Google', 'Pages no longer on Google'],
  fdName_duplicate: ['Zwei Seiten zum selben Thema', 'Two pages on the same topic'],
  fdName_menu: ['Weiter Weg von der Startseite', 'Far from the homepage'],
  fdName_island: ['Abgeschnittene Seiten', 'Cut off pages'],
  fdName_loading: ['Langsamere Seiten', 'Slower pages'],

  // Evidence
  fdClicksPerPage: ['Google-Klicks je Seite in 30 Tagen', 'Google clicks per page in 30 days'],
  fdPageNumber: ['Seite {number}', 'Page {number}'],
  fdPagesShown: [
    '{shown, number} von {total, plural, one {# Seite} other {# Seiten}}',
    '{shown, number} of {total, plural, one {# page} other {# pages}}',
  ],
  fdWayLost: [
    'Vorher {before, plural, one {# Klick} other {# Klicks}} bis {page}, jetzt kein Weg',
    'Before {before, plural, one {# click} other {# clicks}} to {page}, now no path',
  ],
  fdWayLonger: [
    'Vorher {before, plural, one {# Klick} other {# Klicks}} bis {page}, jetzt {after}',
    'Before {before, plural, one {# click} other {# clicks}} to {page}, now {after}',
  ],
  fdHome: ['Start', 'Home'],
  fdLoadLabel: [
    'Ladezeit von {count, plural, one {# Seite} other {# Seiten}} vorher und jetzt',
    'Loading time of {count, plural, one {# page} other {# pages}} before and now',
  ],
  fdMiddle: ['Mitte {time}', 'Median {time}'],
  fdIslandLabel: [
    '{reached, plural, one {# Seite ist} other {# Seiten sind}} von der Startseite erreichbar, {count, number} nicht',
    '{reached, plural, one {# page is} other {# pages are}} reachable from the homepage, {count, number} not',
  ],
  fdReachable: ['erreichbar', 'reachable'],
  fdOnlyHome: ['Nur die Startseite wurde geprüft', 'Only the homepage was checked'],
  fdImportNoAnswers: ['Beim Import gibt es keine Serverantworten', 'An import has no server responses'],
  fdAbsent: ['fehlt', 'missing'],
  fdNoFolder: ['Ohne Ordner', 'No folder'],
  fdWayTitle: ['Weg von der Startseite', 'Path from the homepage'],
  fdResponseTitle: ['Antwortzeit je Seite, {device}', 'Response time per page, {device}'],
  fdContentTitle: ['Ladezeit je Seite, {device}', 'Loading time per page, {device}'],
  fdPairTitle: ['Einblendungen bei Google', 'Impressions on Google'],
  fdIslandTitle: ['Von der Startseite aus', 'From the homepage'],
  fdAreasTitle: ['Betroffene Seiten je Bereich', 'Affected pages by area'],

  // Pages Google lost
  fdIndex_gone: [
    '{count, plural, one {# Seite mit Google-Klicks fehlt} other {# Seiten mit Google-Klicks fehlen}}',
    '{count, plural, one {# page with Google clicks is missing} other {# pages with Google clicks are missing}}',
  ],
  fdIndex_noindex: [
    '{count, plural, one {# Seite} other {# Seiten}} mit Google-Klicks auf noindex',
    '{count, plural, one {# page} other {# pages}} with Google clicks set to noindex',
  ],
  fdIndex_canonical: [
    '{count, plural, one {# Seite verweist} other {# Seiten verweisen}} Google auf eine andere Adresse',
    '{count, plural, one {# page points} other {# pages point}} Google to another address',
  ],
  fdIndexCause_gone: [
    'Im letzten Lauf waren sie erreichbar, jetzt nicht mehr.',
    'They were reachable in the last run and no longer are.',
  ],
  fdIndexCause_noindex: [
    'Seit dem letzten Lauf verbieten sie Google die Aufnahme.',
    'Since the last run they tell Google not to index them.',
  ],
  fdIndexCause_canonical: [
    'Ihr Canonical nennt seit dem letzten Lauf eine andere Seite.',
    'Their canonical has named another page since the last run.',
  ],
  fdIndexStep_gone: ['Seiten wiederherstellen oder weiterleiten', 'Restore or redirect the pages'],
  fdIndexStep_noindex: ['noindex entfernen', 'Remove noindex'],
  fdIndexStep_canonical: ['Canonical korrigieren', 'Correct the canonical'],
  fdIndexFix_gone: [
    'Stelle die Seiten wieder her. Gibt es sie nicht mehr, leite sie mit 301 auf die passendste Seite weiter.',
    'Restore the pages. If they are gone for good, redirect them with a 301 to the closest match.',
  ],
  fdIndexFix_noindex: [
    'Entferne noindex aus dem Meta-Tag oder dem X-Robots-Tag. Oft reicht eine Einstellung der Vorlage oder des SEO-Plugins.',
    'Remove noindex from the meta tag or the X-Robots-Tag. One setting in the template or SEO plugin is often enough.',
  ],
  fdIndexFix_canonical: [
    'Setze den Canonical jeder Seite auf ihre eigene Adresse, wenn sie eigenständig gefunden werden soll.',
    'Point the canonical of each page to its own address if it should be found on its own.',
  ],
  fdIndexWas_gone: ['Erreichbar', 'Reachable'],
  fdIndexWas_noindex: ['Bei Google erlaubt', 'Indexable'],
  fdIndexWas_canonical: ['Eigene Adresse', 'Own address'],
  fdIndexNow_gone: ['Fehlt', 'Missing'],
  fdIndexNow_noindex: ['noindex', 'noindex'],
  fdIndexNow_canonical: ['Andere Adresse', 'Other address'],
  fdIndexThen: [
    'Beantrage für die wichtigsten Seiten in der Search Console die Indexierung.',
    'Request indexing for the most important pages in Search Console.',
  ],
  fdIndexDone: [
    'Erledigt, wenn der nächste Crawl die Seiten wieder als indexierbar zeigt.',
    'Done when the next crawl shows the pages as indexable again.',
  ],

  fdPair: ['Zwei Seiten konkurrieren um dieselbe Suche', 'Two pages compete for the same search'],
  fdPairCause: [
    'Der Inhalt ist fast gleich, und Google zeigt beide.',
    'Their content is almost the same and Google shows both.',
  ],
  fdPairStep: ['Seiten zusammenlegen', 'Merge the pages'],
  fdPairFix: [
    'Übernimm alles Nützliche in die Seite mit mehr Einblendungen und leite die andere mit 301 dorthin weiter.',
    'Move everything useful to the page with more impressions and redirect the other one to it with a 301.',
  ],
  fdPairThen: [
    'Sollen beide bleiben, gib jeder ein eigenes Thema mit eigenem Titel und Text.',
    'If both should stay, give each its own topic with its own title and text.',
  ],
  fdPairDone: [
    'Erledigt, wenn nur noch eine der beiden Seiten zu diesem Thema gefunden wird.',
    'Done when only one of the two pages is found for this topic.',
  ],

  fdMenu: [
    '{count, plural, one {# Seite ist} other {# Seiten sind}} schwerer erreichbar',
    '{count, plural, one {# page is} other {# pages are}} harder to reach',
  ],
  fdMenuCause: [
    'Auf {source} fehlen Links, die es vorher gab.',
    'Links that existed before are missing on {source}.',
  ],
  fdMenuStep: ['Links wieder einbauen', 'Put the links back'],
  fdMenuFix: [
    'Vergleiche Menü und Inhalt von {source} mit dem letzten Lauf und baue die fehlenden Links wieder ein.',
    'Compare the menu and content of {source} with the last run and put the missing links back.',
  ],
  fdMenuThen: [
    'Sollen die Links wegbleiben, verlinke die Seiten von einer passenden Übersichtsseite.',
    'If the links should stay away, link the pages from a suitable overview page.',
  ],
  fdMenuDone: [
    'Erledigt, wenn die Seiten wieder so nah an der Startseite liegen wie vorher.',
    'Done when the pages are as close to the homepage as before.',
  ],

  fdIsland: [
    '{count, plural, one {# Seite ist} other {# Seiten sind}} von der Website abgeschnitten',
    '{count, plural, one {# page is} other {# pages are}} cut off from the website',
  ],
  fdIslandCause: [
    'Von der Startseite führt kein Link dorthin.',
    'No link leads there from the homepage.',
  ],
  fdIslandStep: ['Einstiegsseite verlinken', 'Link the entry page'],
  fdIslandFix: [
    'Verlinke {entry} im Menü oder auf einer thematisch passenden Seite.',
    'Link {entry} in the menu or on a page with a related topic.',
  ],
  fdIslandThen: [
    'Verlinke von dort die übrigen Seiten. Was niemand mehr braucht, leitest du weiter oder entfernst es.',
    'Link the remaining pages from there. Redirect or remove what nobody needs anymore.',
  ],
  fdIslandDone: [
    'Erledigt, wenn alle Seiten von der Startseite aus erreichbar sind.',
    'Done when all pages can be reached from the homepage.',
  ],

  fdLoad: ['Seiten unter {pattern} laden langsamer', 'Pages under {pattern} load more slowly'],
  fdLoadCause: [
    'Gemessen an {sample, number} von {count, plural, one {# Seite} other {# Seiten}}, Mitte vorher {before}, jetzt {after}.',
    'Measured on {sample, number} of {count, plural, one {# page} other {# pages}}, median before {before}, now {after}.',
  ],
  fdLoadStepServer: ['Antwortzeit des Servers prüfen', 'Check the server response time'],
  fdLoadStepContent: [
    'Größtes Element der Vorlage beschleunigen',
    'Speed up the largest element of the template',
  ],
  fdLoadFixServer: [
    'Prüfe, was sich an Vorlage, Cache oder Datenbank geändert hat. Liefere die Seiten wieder aus dem Cache aus.',
    'Check what changed in the template, cache or database. Serve the pages from the cache again.',
  ],
  fdLoadFixContent: [
    'Prüfe das große Bild oder die Überschrift oben auf der Seite. Verkleinere das Bild und lade Skripte später.',
    'Check the large image or heading at the top of the page. Make the image smaller and load scripts later.',
  ],
  fdLoadThen: [
    'Alle Seiten nutzen dieselbe Vorlage. Eine Änderung dort hilft allen.',
    'All pages share one template. A change there helps all of them.',
  ],
  fdLoadDone: [
    'Erledigt, wenn die Mitte im nächsten Lauf wieder im grünen Bereich liegt.',
    'Done when the median is back in the green range in the next run.',
  ],

  fdRuleDone: [
    'Erledigt, wenn der nächste Crawl den Befund auf keiner Seite mehr findet.',
    'Done when the next crawl finds this on no page.',
  ],
  fdCheckAgain: [
    'Starte danach einen neuen Crawl. Er zeigt, ob alles passt.',
    'Then start a new crawl. It shows whether everything is right.',
  ],

  // Overview
  fdAnswerTime: ['Antwortzeit', 'Response time'],
  fdFiles: ['Dateien', 'Files'],
  fdFilesChecked: ['Geprüft', 'Checked'],
  fdFilesUnchecked: ['Ungeprüft', 'Unchecked'],
  fdUpTo: ['Bis {time}', 'Up to {time}'],
  fdOver: ['Über {time}', 'Over {time}'],
  fdBetween: ['{from} bis {to}', '{from} to {to}'],
  fdWhyDetails: [
    'Der letzte Lauf hat keine Seitendetails mehr.',
    'The last run no longer keeps page details.',
  ],
  fdWhyFailed: [
    'Der Vergleich ließ sich gerade nicht laden.',
    'The comparison could not be loaded just now.',
  ],
  fdWhyRules: [
    'Die Prüfregeln haben sich seit dem letzten Lauf geändert.',
    'The checks have changed since the last run.',
  ],
  fdWhyFindings: [
    'Einige Befunde hat nur einer der beiden Läufe geprüft. Mehr zeigt der Vergleich.',
    'Some findings were checked in one of the two runs only. The comparison shows more.',
  ],
  fdWhyPages: [
    'Die beiden Läufe haben nicht dieselben Seiten geprüft.',
    'The two runs did not check the same pages.',
  ],

  // Structure
  fdStructure: ['Struktur', 'Structure'],
  fdMatrix: ['Bereiche nach Klicks von der Startseite', 'Areas by clicks from the homepage'],
  fdFromHome: ['Klicks von der Startseite', 'Clicks from the homepage'],
  fdOtherFolders: ['Weitere Ordner', 'Other folders'],
  fdCell: [
    '{area}, {depth}, {count, plural, one {# Seite} other {# Seiten}}.',
    '{area}, {depth}, {count, plural, one {# page} other {# pages}}.',
  ],
  fdCellBefore: ['Im letzten Lauf {count, number}.', '{count, number} in the last run.'],
  fdLastRun: ['Letzter Lauf', 'Last run'],
  fdLastRunHint: ['Zeigt den Stand vom {date} als Umriss.', 'Shows {date} as an outline.'],
  fdLastRunNone: ['Es gibt keinen vergleichbaren früheren Lauf.', 'There is no comparable earlier run.'],
  fdNear: ['Bis 3 Klicks', 'Up to 3 clicks'],
  fdFar: ['4 bis 5 Klicks', '4 to 5 clicks'],
  fdTooFar: ['Ab 6 Klicks', '6 clicks or more'],
  fdMedianHint: [
    'Die Hälfte der Seiten liegt höchstens so viele Klicks von der Startseite entfernt.',
    'Half of the pages are at most this many clicks from the homepage.',
  ],
  fdSubfolders: ['Unterordner', 'Subfolders'],
  fdNoSubfolders: ['Keine Unterordner', 'No subfolders'],
  fdWeakPages: ['Wichtig, aber schwach verlinkt', 'Important but weakly linked'],
  fdWeakHint: [
    'Seiten mit vielen Google-Klicks, auf die nur wenige andere Seiten verlinken.',
    'Pages with many Google clicks that few other pages link to.',
  ],
  fdLinksFrom: ['Links', 'Links'],
  fdNoWeak: ['Keine Seite betroffen', 'No page affected'],
  fdWeakNeedsSearch: ['Dafür fehlt die Search Console', 'This needs Search Console'],
  fdAreaLost: [
    'Von der Startseite führt kein Weg in diesen Bereich.',
    'No path leads from the homepage to this area.',
  ],
  fdAreaPartLost: [
    '{count, plural, one {# Seite ist} other {# Seiten sind}} von der Startseite nicht erreichbar.',
    '{count, plural, one {# page is} other {# pages are}} not reachable from the homepage.',
  ],
  fdAreaDeeper: [
    'Der Bereich ist von {before} auf {median} Klicks abgerutscht.',
    'The area slipped from {before} to {median} clicks.',
  ],
  fdAreaDeep: [
    '{count, plural, one {# Seite liegt} other {# Seiten liegen}} vier oder mehr Klicks entfernt.',
    '{count, plural, one {# page is} other {# pages are}} four or more clicks away.',
  ],
  fdAreaWeak: [
    '{count, plural, one {# wichtige Seite ist} other {# wichtige Seiten sind}} schwach verlinkt.',
    '{count, plural, one {# important page is} other {# important pages are}} weakly linked.',
  ],
  fdAreaGood: ['Alle Seiten sind gut erreichbar.', 'All pages are easy to reach.'],
  fdNothingToDo: ['Hier ist nichts zu tun', 'Nothing to do here'],
  fdStepLink: ['Seiten von der Website aus verlinken', 'Link the pages from the website'],
  fdStepMenu: ['Bereich näher an die Startseite holen', 'Bring the area closer to the homepage'],
  fdStepWeak: ['Links von passenden Seiten ergänzen', 'Add links from related pages'],
  fdStepContent: ['Links im Text ergänzen', 'Add links in the text'],
  fdFixLink: [
    'Verlinke die Seiten im Menü oder von thematisch passenden Seiten. Was niemand mehr braucht, leitest du weiter oder entfernst es.',
    'Link the pages in the menu or from related pages. Redirect or remove what nobody needs anymore.',
  ],
  fdFixMenu: [
    'Nimm den Bereich ins Menü auf oder verlinke ihn von einer Übersichtsseite. Drei Klicks sind ein gutes Ziel.',
    'Add the area to the menu or link it from an overview page. Three clicks are a good target.',
  ],
  fdFixWeak: [
    'Ergänze Links im Haupttext thematisch verwandter Seiten.',
    'Add links in the main text of related pages.',
  ],
  fdListNear: [
    'Diese Seiten sind mit wenigen Klicks erreichbar.',
    'These pages can be reached with a few clicks.',
  ],
  fdPickGroup: ['Wähle eine Gruppe', 'Choose a group'],
  fdPickGroupText: [
    'Seiten ohne Weg, mit nur einer Quellseite oder ab vier Klicks brauchen zuerst Links.',
    'Pages without a path, with only one referring page or four or more clicks away need links first.',
  ],
  fdFindPages: ['Seiten finden', 'Find pages'],
  fdAllPages: ['Alle Seiten', 'All pages'],
  fdOrphans: ['Nur in der Sitemap', 'Only in the sitemap'],
  fdStrongest: ['Stärkste Seiten', 'Strongest pages'],
  fdWeakest: ['Schwächste Seiten', 'Weakest pages'],

  // Comparison
  fdChanged: ['Was sich geändert hat', 'What changed'],
  fdComparison: ['Vergleich', 'Comparison'],
  fdRun: ['Nr. {number}', 'No. {number}'],
  fdOlder: ['Früherer Lauf', 'Earlier run'],
  fdNewer: ['Späterer Lauf', 'Later run'],
  fdNeedsTwo: [
    'Nach dem nächsten Crawl siehst du hier, was neu und was behoben ist.',
    'After the next crawl you will see what is new and what is fixed.',
  ],
  fdNew: ['Neu', 'New'],
  fdFixed: ['Behoben', 'Fixed'],
  fdSame: ['Unverändert', 'Unchanged'],
  fdUnchecked: ['Ungeprüft', 'Unchecked'],
  fdShow: ['Anzeigen', 'Show'],
  fdMostly: ['Vor allem „{rule}“', 'Mostly “{rule}”'],
  fdNoneOfThem: ['Keine Befunde', 'No findings'],
  fdOpenNote: ['Nur in einem Lauf geprüft', 'Checked in one run only'],
  fdOpenWhy: [
    'Der andere Lauf hat diese Regel auf diesen Seiten nicht geprüft.',
    'The other run did not check these pages for this.',
  ],
  fdFlow: [
    '{fixed, number} behoben, {same, number} unverändert, {added, number} neu, {open, number} nicht vergleichbar',
    '{fixed, number} fixed, {same, number} unchanged, {added, number} new, {open, number} not comparable',
  ],
  fdFixedCount: ['{count, number} behoben', '{count, number} fixed'],
  fdSameCount: ['{count, number} unverändert', '{count, number} unchanged'],
  fdNewCount: ['{count, number} neu', '{count, number} new'],
  fdFixedAndNew: ['Behoben und neu', 'Fixed and new'],
  fdScaleHint: [
    '{fixed, number} behoben, {new, number} neu, {unchanged, number} unverändert. Große Werte sind gestaucht.',
    '{fixed, number} fixed, {new, number} new, {unchanged, number} unchanged. Large values are compressed.',
  ],
  fdNewRule: ['Neue Regel, noch kein Vergleich', 'New check, no comparison yet'],
  fdRules_new: ['Befunde nach Regel, neu zuerst', 'Findings by check, new first'],
  fdRules_fixed: ['Befunde nach Regel, behoben zuerst', 'Findings by check, fixed first'],
  fdRules_unchanged: ['Befunde nach Regel, unverändert zuerst', 'Findings by check, unchanged first'],
  fdRules_open: [
    'Befunde nach Regel, nicht vergleichbar zuerst',
    'Findings by check, not comparable first',
  ],
  fdRulesTable: ['Befunde nach Regel', 'Findings by check'],
  fdNoRules: ['Beide Läufe sind ohne Befund', 'Both runs are free of findings'],
  fdOnlyCounts: ['Seiten lassen sich nicht vergleichen', 'Pages cannot be compared'],
  fdFigures: ['Kennzahlen beider Läufe', 'Figures of both runs'],
  fdDepthMedian: ['Klicktiefe (Median)', 'Click depth (median)'],
  fdSharedFindings: ['Vergleichbare Befunde', 'Comparable findings'],
  fdSharedHint: [
    'Zählt nur Prüfungen, die beide Läufe haben. Insgesamt sind es {before} in {first} und {after} in {second}.',
    'Counts only checks that both runs have. In total it is {before} in {first} and {after} in {second}.',
  ],
  fdSharedHealth: ['Nur Prüfungen, die beide Läufe haben', 'Only checks that both runs have'],
  fdNotMeasured: ['In einem der Läufe nicht gemessen', 'Not measured in one of the runs'],
  fdBothRuns: ['Dieser Befund in beiden Läufen', 'This finding in both runs'],
  fdFine: ['In Ordnung', 'Fine'],
  fdAffected: ['Betroffen', 'Affected'],
  fdStartNew: [
    'Beginne mit den neuen Seiten. Prüfe, was sich dort zuletzt geändert hat.',
    'Start with the new pages. Check what changed there recently.',
  ],
  fdFixedMeans: [
    'Behoben heißt, dass der spätere Lauf die Seite geprüft und den Befund nicht mehr gefunden hat.',
    'Fixed means that the later run checked the page and no longer found this.',
  ],
} satisfies Record<string, readonly [string, string]>
