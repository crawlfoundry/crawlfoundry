// The guided review of suggestions in the Action Center. Facts and steps of the server stand in
// action-messages.ts (review…).
export const suggestionsMessages = {
  sgTab: ['Vorschläge', 'Suggestions'],
  sgTitle_fix: ['Fehler beheben', 'Fix a problem'],
  sgBrokenTarget: [
    'Kaputtes Linkziel auf {count, plural, one {einer Seite} other {# Seiten}}',
    'Broken destination linked from {count, plural, one {one page} other {# pages}}',
  ],
  sgTitle_improve: ['Seite verbessern', 'Improve a page'],
  sgTitle_recover: ['Klicks zurückholen', 'Win back clicks'],
  sgTitle_write: ['Seite schreiben', 'Write a page'],
  sgTitle_redirect: ['Adresse weiterleiten', 'Redirect an address'],
  sgTitle_checkLinks: ['Links prüfen', 'Check links'],
  sgTitle_earnLinks: ['Links gewinnen', 'Earn links'],
  sgTitle_answer: ['Frage beantworten', 'Answer a question'],
  sgTitle_compare: ['Beispiele vergleichen', 'Compare examples'],
  sgMorePages: [
    '{page} und {count, plural, one {eine weitere Seite} other {# weitere Seiten}}',
    '{page} and {count, plural, one {one more page} other {# more pages}}',
  ],
  sgMeasured: ['Das haben wir gemessen', 'What we measured'],
  sgClickPeriods: [
    '{current} · {clicks} Klicks. Zum Vergleich {previous} · {before} Klicks.',
    '{current} · {clicks} clicks. Compare with {previous} · {before} clicks.',
  ],
  sgMoreAffected: ['und {count} weitere', 'and {count} more'],
  sgGroupPlan: [
    'Du planst eine Aufgabe für alle Seiten. Prüfe zuerst die gemeinsame Vorlage.',
    'Plan one task for all pages. Check the shared template first.',
  ],
  sgRemaining: [
    'Weiter vorhanden auf {count, plural, one {einer Seite} other {# Seiten}}',
    'Still present on {count, plural, one {one page} other {# pages}}',
  ],
  sgAuditFinding: ['Fund im Site Audit öffnen', 'Open finding in Site Audit'],
  sgPageCount: ['{count} Seiten', '{count} pages'],
  sgDo: ['Das machst du', 'What to do'],
  sgBenefit_low: ['Bringt wenig', 'Small gain'],
  sgBenefit_medium: ['Bringt etwas', 'Some gain'],
  sgBenefit_high: ['Bringt viel', 'Big gain'],
  sgBenefitHint: ['Grobe Einordnung, keine Vorhersage.', 'A rough estimate, no forecast.'],
  sgFrom: ['{source}, {date}', '{source}, {date}'],

  sgPictureWeeks: ['Klicks auf diese Seite je Woche', 'Clicks on this page per week'],
  sgPicturePlaces: ['Platz bei Google je Woche', 'Google position per week'],
  sgPicturePlace: ['Platz bei Google', 'Google position'],
  sgPictureRate: [
    'Klicks je 100 Einblendungen auf gleichem Platz',
    'Clicks per 100 impressions at the same position',
  ],
  sgPictureLoss: ['Klicks über Google', 'Clicks from Google'],
  sgPictureSites: ['Diese Websites verlinken die Adresse', 'These websites link to the address'],
  sgYourPage: ['Deine Seite', 'Your page'],
  sgOtherPages: [
    '{count, plural, one {Andere Seite} other {# andere Seiten}}',
    '{count, plural, one {Other page} other {# other pages}}',
  ],
  sgBefore: ['Vorher', 'Before'],
  sgNow: ['Jetzt', 'Now'],
  sgWeekValue: ['Woche ab {date}: {value}', 'Week of {date}: {value}'],
  sgFirstPage: ['Erste Seite', 'First page'],
  sgSecondPage: ['Zweite Seite', 'Second page'],
  sgLinks: [
    '{count, plural, one {# Link} other {# Links}}',
    '{count, plural, one {# link} other {# links}}',
  ],

  sgTake: ['Übernehmen', 'Add to plan'],
  sgReject: ['Ablehnen', 'Decline'],
  sgWhy: ['Warum lehnst du ab?', 'Why do you decline?'],
  sgWhy_not_relevant: ['Passt nicht', 'Does not fit'],
  sgWhy_wrong_finding: ['Stimmt nicht', 'Not true'],
  sgWhy_later: ['Später', 'Later'],
  sgThen_not_relevant: [
    'Dieses Thema schlagen wir nicht mehr vor.',
    'We will not suggest this topic again.',
  ],
  sgThen_wrong_finding: [
    'Kommt nur mit neuen Messwerten wieder.',
    'Only comes back with new measurements.',
  ],
  sgThen_later: [
    'Kommt in vier Wochen wieder, wenn es dann noch stimmt.',
    'Comes back in four weeks if it still holds.',
  ],
  sgBackOn: [
    'Kommt am {date} wieder, wenn es dann noch stimmt.',
    'Comes back on {date} if it still holds.',
  ],
  sgPlanned: ['Steht im Plan', 'In your plan'],
  sgPlannedHint: [
    'Du findest die Aufgabe in der Spalte „Geplant“.',
    'You will find the task in the “Planned” column.',
  ],
  sgRejected: ['Abgelehnt', 'Declined'],
  sgRejectedFor: ['Abgelehnt: {reason}', 'Declined: {reason}'],
  sgOutdated: ['Nicht mehr aktuell', 'No longer current'],
  sgOutdatedHint: [
    'Jemand hat schon entschieden oder es gibt neue Messwerte. Der neue Stand steht in der Liste.',
    'Someone already decided or there are new measurements. The list shows the new state.',
  ],
  sgFaster: ['Jemand war schneller', 'Someone was faster'],
  sgFasterPlanned: ['Die Aufgabe steht schon im Plan.', 'The task is already in your plan.'],
  sgFasterRejected: [
    'Der Vorschlag ist schon abgelehnt: {reason}.',
    'The suggestion is already declined: {reason}.',
  ],
  sgWorked: [
    'Daran wird schon gearbeitet. Die Aufgabe bleibt im Plan.',
    'Someone is already working on it. The task stays in your plan.',
  ],
  sgRetry: [
    'Gerade haben sich Daten geändert. Versuche es noch einmal.',
    'Data just changed. Please try again.',
  ],
  sgReadOnly: ['Du kannst hier nur lesen.', 'You can only read here.'],
  sgDecided: ['{state}. Weiter mit: {next}', '{state}. Next: {next}'],
  sgBackInPlan: ['Die Aufgabe steht wieder im Plan.', 'The task is back in your plan.'],
  sgBackInList: ['Der Vorschlag ist wieder offen.', 'The suggestion is open again.'],

  sgDone: ['Alles durchgesehen', 'All reviewed'],
  sgDonePlanned: [
    '{count, plural, one {Eine neue Aufgabe steht im Plan} other {# neue Aufgaben stehen im Plan}}',
    '{count, plural, one {One new task is in your plan} other {# new tasks are in your plan}}',
  ],
  sgDoneHint: [
    'Was sich von selbst erledigt, legen wir mit Grund ab.',
    'We file away what resolves itself, with the reason.',
  ],
  sgOpenPlan: ['Plan öffnen', 'Open plan'],

  sgNone: ['Gerade nichts zu tun', 'Nothing to do right now'],
  sgNoneShort: ['Alles geprüft', 'All checked'],
  sgNoneHint: [
    'In deinen Daten steht gerade nichts, was du ändern solltest.',
    'Your data shows nothing you should change right now.',
  ],
  sgNoneHeld: [
    '{count, plural, one {Eine Auffälligkeit haben wir gesehen. Sie ist noch kein Grund} other {# Auffälligkeiten haben wir gesehen. Keine davon ist gerade ein Grund}} für eine Aufgabe.',
    '{count, plural, one {We saw one thing. It is no reason} other {We saw # things. None of them is a reason}} for a task right now.',
  ],
  sgNoSearch: [
    'Ohne Search Console sehen wir keine Klicks. Deshalb können Vorschläge fehlen.',
    'Without Search Console we see no clicks, so suggestions may be missing.',
  ],
  sgChecked: ['Das haben wir geprüft', 'What we checked'],
  sgHeld: ['Gesehen, aber nicht vorgeschlagen', 'Seen but not suggested'],
  sgSource_crawl: ['Site Audit', 'Site audit'],
  sgSource_search: ['Search Console', 'Search Console'],
  sgSource_rankings: ['Rankings', 'Rankings'],
  sgSource_competition: ['Wettbewerb', 'Competition'],
  sgSource_backlinks: ['Backlinks', 'Backlinks'],
  sgSource_content: ['Inhalte', 'Content'],
  sgAmount_crawl: [
    '{n, plural, one {# Seite} other {# Seiten}}',
    '{n, plural, one {# page} other {# pages}}',
  ],
  sgAmount_search: [
    '{n, plural, one {# Seite} other {# Seiten}}',
    '{n, plural, one {# page} other {# pages}}',
  ],
  sgAmount_rankings: [
    '{n, plural, one {# Keyword} other {# Keywords}}',
    '{n, plural, one {# keyword} other {# keywords}}',
  ],
  sgAmount_competition: [
    '{n, plural, one {# Wettbewerber} other {# Wettbewerber}}',
    '{n, plural, one {# competitor} other {# competitors}}',
  ],
  sgAmount_backlinks: [
    '{n, plural, one {# Bericht} other {# Berichte}}',
    '{n, plural, one {# report} other {# reports}}',
  ],
  sgAmount_content: [
    '{n, plural, one {# Seite} other {# Seiten}}',
    '{n, plural, one {# page} other {# pages}}',
  ],
  sgNoData: ['Keine Daten', 'No data'],
  sgNotConnected: ['Nicht verbunden', 'Not connected'],

  sgStart: ['Noch keine Daten geprüft', 'No data checked yet'],
  sgRefreshAudit: [
    'Starte einen neuen Crawl, um ältere Befunde erneut zu prüfen.',
    'Start a new crawl to recheck older findings.',
  ],
  sgStartHint: [
    'Prüfe zuerst deine Website. Danach siehst du hier, was sich lohnt.',
    'Check your website first. Then you will see here what is worth doing.',
  ],
  sgOff: ['Vorschläge sind hier nicht verfügbar', 'Suggestions are not available here'],

  sgArchive: ['Abgelegt', 'Filed away'],
  sgArchiveNone: ['Noch nichts', 'Nothing yet'],
  sgArchiveCount: ['{count} mit Grund', '{count} with a reason'],
  sgArchiveTitle: ['Das haben wir weggelegt', 'What was filed away'],
  sgArchiveHint: ['Abgelehnt oder überholt', 'Declined or outdated'],
  sgArchiveEmpty: [
    'Noch nichts. Was du ablehnst oder was sich erledigt, steht hier mit Grund und Datum.',
    'Nothing yet. What you decline or what resolves itself is listed here with reason and date.',
  ],
  sgFetch: ['Zurückholen', 'Bring back'],
  sgFetchOf: ['Zurückholen: {task}', 'Bring back: {task}'],
  sgDetail_page_changed: ['Die Seite hat sich geändert.', 'The page has changed.'],
  sgDetail_new_report: [
    'Ein neuer Bericht zeigt das Problem nicht mehr.',
    'A new report no longer shows the problem.',
  ],
  sgDetail_rank_changed: ['Der Platz bei Google hat sich geändert.', 'The Google position has changed.'],
  sgDetail_source_changed: ['Es gibt neuere Daten.', 'There is newer data.'],

  acStillNeeded: ['Nicht mehr nötig?', 'No longer needed?'],
  acKeepTask: ['Behalten', 'Keep'],
  acKeepTaskOf: ['Behalten: {task}', 'Keep: {task}'],
  acFileTask: ['Ablegen', 'File away'],
  acFileTaskOf: ['Ablegen: {task}', 'File away: {task}'],
  acKeptNote: [
    'Die Aufgabe bleibt, auch wenn sich die Messwerte geändert haben.',
    'The task stays although the measurements have changed.',
  ],
} as const
