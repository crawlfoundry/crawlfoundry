export const areaMessages = {
  arSearch: ['Keywords durchsuchen', 'Search keywords'],
  arTitle: ['Lokale Rankings', 'Local rankings'],
  arImport: ['Gebietsmessung importieren', 'Import area measurement'],
  arFile: ['JSON-Datei', 'JSON file'],
  arFormat: [
    'Pro Datei ein Keyword und ein Gerät. Übernimm alle geplanten Koordinaten. Gib unter urls die öffentlichen Treffer ab Platz 1 an. Bei einem Ausfall trägst du null ein.',
    'Use one keyword and one device per file. Include all planned coordinates. Under urls, list public results from rank 1 onwards. Enter null for failed points.',
  ],
  arTemplate: ['JSON-Vorlage anzeigen', 'Show JSON template'],
  arTemplateHelp: [
    'Ersetze die Platzhalter. observedAt ist die Messzeit in UTC als Unix-Millisekunden.',
    'Replace the placeholders. observedAt is the observation time in UTC Unix milliseconds.',
  ],
  arInvalid: [
    'Prüfe das JSON, die eindeutigen Koordinaten im Radius und die Trefferlisten. Erlaubt sind 1 bis 225 Punkte und bis zu 100 verschiedene öffentliche URLs pro Punkt.',
    'Check the JSON, unique coordinates within the radius and result lists. Use 1 to 225 points and up to 100 distinct public URLs per point.',
  ],
  arField: ['Prüfe das Feld {field}.', 'Check the field {field}.'],
  arWrongSite: [
    'Die Messung muss zu {site} gehören und in der Vergangenheit liegen.',
    'The measurement must belong to {site} and have been taken in the past.',
  ],
  arSize: [
    'Für den Import sind höchstens 1.000.000 UTF-8-Bytes möglich.',
    'The import size limit is 1,000,000 UTF-8 bytes.',
  ],
  arStatus: [
    '{done} abgeschlossen{partial, plural, =0 {} other { · # teilweise geprüft}} · {missing, plural, one {1 fehlt} other {# fehlen}}',
    '{done} complete{partial, plural, =0 {} other { · # partial}} · {missing} missing',
  ],
  arPlanned: [
    '{n, plural, one {1 Punkt geplant} other {# Punkte geplant}}',
    '{n, plural, one {1 planned point} other {# planned points}}',
  ],
  arDepth: ['Prüftiefe {n}', 'Target depth {n}'],
  arNotFoundDepth: ['> {n}', '> {n}'],
  arKeywords: ['Keywords (max. 20)', 'Keywords (max 20)'],
  arRatesMissing: [
    'Kein aktiver Tarif für automatische Gebietsabrufe verdrahtet. Standort, Raster und Höchstbeträge lassen sich speichern; Ergebnisse können per JSON importiert werden.',
    'No active tariff is wired for automated area lookups. Location, grid and budget caps can be saved; results can be imported as JSON.',
  ],
  arReasonRates: ['Tarif nicht verfügbar', 'Rate unavailable'],
  arReasonBudget: ['Höchstbetrag überschritten', 'Budget cap exceeded'],
  arReasonBalance: ['Guthaben nicht ausreichend', 'Insufficient balance'],
  arRunning: ['Die Messung läuft gerade.', 'The measurement is running.'],
  arStartsLater: [
    'Startet nach Mitternacht UTC ({time} Uhr), damit die Messung an einem Tag fertig wird.',
    'Starts after midnight UTC ({time}) so that the measurement finishes within one day.',
  ],
  arTight: [
    'Gerade laufen viele große Messungen. Dauert der Abruf länger als einen Tag, bekommst du nur die fertigen Keywords.',
    'Many large measurements are running. If collecting takes longer than a day, you only get the finished keywords.',
  ],
  arTightCloud: [
    'Gerade laufen viele große Messungen. Dauert der Abruf länger als einen Tag, bekommst du nur die fertigen Keywords. Du zahlst nur diese.',
    'Many large measurements are running. If collecting takes longer than a day, you only get the finished keywords. You only pay for those.',
  ],
  arTightOwn: [
    'Gerade laufen viele große Messungen. Dauert der Abruf länger als einen Tag, bekommst du nur die fertigen Keywords. Dein Anbieter berechnet auch die unfertigen.',
    'Many large measurements are running. If collecting takes longer than a day, you only get the finished keywords. Your provider also charges for the unfinished ones.',
  ],
  arPauseSent: [
    'Wenn du pausierst, werden schon gesendete Abfragen noch berechnet.',
    'If you pause, lookups already sent are still charged.',
  ],
  arPauseCloud: [
    'Wenn du pausierst, zahlst du die Keywords, die noch fertig werden.',
    'If you pause, you pay for the keywords that still finish.',
  ],
  arOperator: [
    '„{phrase}“ enthält einen Suchbefehl wie „site:“. Damit lässt sich nicht messen. Entferne ihn oder den Doppelpunkt.',
    '“{phrase}” contains a search command such as “site:”. It cannot be measured. Remove it or the colon.',
  ],
  arActions: ['Aktionen', 'Actions'],
  amOrganic: ['Organisch', 'Organic'],
  amMaps: ['Google Maps', 'Google Maps'],
  amBusinessGone: [
    '„{name}“ ist nicht mehr gespeichert. Wähle das Unternehmen neu aus.',
    '“{name}” is no longer saved. Choose the business again.',
  ],
  amLimit: [
    'Es sind schon {n, number} Unternehmen gespeichert. Mehr passen nicht in diese Website. Wähle eines aus und entferne es, um ein neues aufzunehmen.',
    'This website already has {n, number} saved businesses, which is the maximum. Choose one and remove it to add a new one.',
  ],
  amRemoveNote: [
    'Entfernen löscht das Unternehmen aus dieser Auswahl. Fertige Messungen bleiben erhalten.',
    'Removing takes the business out of this selection. Finished measurements are kept.',
  ],
  amRemoveLocked: [
    'Ein Zeitplan oder Entwurf misst dieses Unternehmen. Beende oder lösche ihn zuerst, dann kannst du es entfernen.',
    'A schedule or draft measures this business. End or delete it first, then you can remove it.',
  ],
  amSearching: ['„{phrase}“ in {place} wird gesucht', 'Searching for “{phrase}” in {place}'],
  amLookups: ['Abfragen', 'Lookups'],
  amMostPerRun: ['höchstens je Termin', 'at most per check'],
  amMostTotal: ['Höchstens insgesamt', 'Maximum in total'],
  amNoReuse: [
    'Jede Abfrage ist neu. Auch Punkte und Suchen ohne Treffer werden berechnet.',
    'Every lookup is new. Points and searches without a match are charged as well.',
  ],
  amOwnNoReuse: [
    'Jede Abfrage ist neu. Dein Anbieter berechnet angenommene Abfragen auch ohne Treffer oder Ergebnis.',
    'Every lookup is new. Your provider charges for accepted requests even if there is no match or no result.',
  ],
  amNextOff: ['Findet nicht statt. {reason}', 'Will not take place. {reason}'],
  amCharged: ['Berechnet: {amount}', 'Charged: {amount}'],
  amRunWaiting: ['Die Messung ist geplant', 'The measurement is scheduled'],
  amRunReady: ['Fertig', 'Finished'],
  amRunPartial: ['Teilweise fertig', 'Partly finished'],
  amRunFailed: ['Kein Ergebnis', 'No result'],
  amRunUnresolved: ['Der Anbieter hat nicht geantwortet', 'The provider did not answer'],
  amRunRefused: ['Nicht gestartet', 'Not started'],
  amReasonPermission: [
    'Wer den Zeitplan freigegeben hat, darf nicht mehr einkaufen. Gib ihn neu frei.',
    'The person who approved the schedule may no longer buy. Approve it again.',
  ],
  amReasonRates: [
    'Preis oder Zugang beim Anbieter haben sich geändert.',
    'The price or the access at the provider has changed.',
  ],
  amReasonBudget: [
    'Guthaben oder Höchstbetrag reichen nicht.',
    'The balance or the maximum is not enough.',
  ],
  amReasonSelection: [
    'Die Auswahl passt nicht mehr zur Website.',
    'The selection no longer matches the website.',
  ],
  amStopped: [
    'Der Dienst für Messungen läuft gerade nicht.',
    'The measurement service is not running right now.',
  ],
  amStoppedNote: [
    'Fällige Messungen starten, sobald er wieder läuft.',
    'Due measurements start as soon as it runs again.',
  ],
} as const
