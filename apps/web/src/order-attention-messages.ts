export const attentionMessages = {
  oaOutage: [
    'DataForSEO ist gerade nicht erreichbar. Wir versuchen es weiter.',
    'DataForSEO is unreachable right now. We keep trying.',
  ],
  oaOutageNote: [
    'Offene Abrufe warten und werden nicht doppelt bestellt. Nächster Versuch {time}.',
    'Open fetches wait and are not ordered twice. Next try {time}.',
  ],
  oaTitle: ['Das fehlt noch', 'Still missing'],
  oaReports: [
    '{count, plural, one {# Bericht fehlt} other {# Berichte fehlen}}',
    '{count, plural, one {# report is missing} other {# reports are missing}}',
  ],
  oaReportsRunning: [
    '{count, plural, one {# Bericht wird abgerufen} other {# Berichte werden abgerufen}}',
    '{count, plural, one {Fetching # report} other {Fetching # reports}}',
  ],
  oaRankings: [
    '{count, plural, one {# Keyword ohne Ranking} other {# Keywords ohne Ranking}}',
    '{count, plural, one {# keyword without a ranking} other {# keywords without a ranking}}',
  ],
  oaRankingsRunning: [
    '{count, plural, one {# Keyword wird gemessen} other {# Keywords werden gemessen}}',
    '{count, plural, one {Measuring # keyword} other {Measuring # keywords}}',
  ],
  oaCrawls: [
    '{count, plural, one {Crawl nicht abgeschlossen} other {# Crawls nicht abgeschlossen}}',
    '{count, plural, one {Crawl not finished} other {# crawls not finished}}',
  ],
  oaCrawlsRunning: [
    '{count, plural, one {Crawl läuft erneut} other {# Crawls laufen erneut}}',
    '{count, plural, one {Crawling again} other {# crawls running again}}',
  ],
  oaWhy_unsent: [
    'Die Abrufe kamen nicht rechtzeitig an die Reihe und wurden nie an den Anbieter gesendet.',
    'The fetches did not get their turn in time and were never sent to the supplier.',
  ],
  oaWhy_supplier: [
    'Der Anbieter war nicht erreichbar oder hat zu spät geantwortet.',
    'The supplier was unavailable or answered too late.',
  ],
  oaWhy_rejected: [
    'Der Anbieter hat diese Abfragen abgelehnt.',
    'The supplier rejected these requests.',
  ],
  oaWhy_lost: [
    'Der Anbieter hat geantwortet, aber die Antwort konnte nicht gespeichert werden.',
    'The supplier answered, but the answer could not be saved.',
  ],
  oaWhy_operator: [
    'Das Konto beim Anbieter hat den Abruf nicht zugelassen. Der Betreiber muss es prüfen.',
    'The supplier account did not allow the fetch. The operator has to check it.',
  ],
  oaWhy_access: [
    'Der Zugriff auf die Website hat sich geändert, bevor die Daten da waren.',
    'Access to the website changed before the data arrived.',
  ],
  oaWhy_rankings: [
    'Der Anbieter hat dafür kein Ergebnis geliefert. Gelieferte Rankings bleiben gespeichert.',
    'The supplier delivered no result. Rankings it did deliver stay saved.',
  ],
  oaWhyCrawls: ['Die Gründe stehen in den Details.', 'The reasons are listed in the details.'],
  oaAlso: [
    '{count, plural, one {# weiterer Abruf läuft bereits.} other {# weitere Abrufe laufen bereits.}}',
    '{count, plural, one {# more fetch is already running.} other {# more fetches are already running.}}',
  ],
  oaNothing: ['Nichts berechnet', 'Nothing charged'],
  oaCharged: ['{amount} berechnet', '{amount} charged'],
  oaUnclear: ['Betrag wird geprüft', 'Amount being checked'],
  oaAtMost: ['Höchstens {amount}', 'At most {amount}'],
  oaFree: ['Kostenlos', 'Free'],
  oaFetch: ['Fehlende abrufen', 'Fetch missing'],
  oaMeasure: ['Erneut messen', 'Measure again'],
  oaRestart: ['Neu starten', 'Start again'],
  oaOpenSite: ['Site Audit öffnen', 'Open site audit'],
  oaProgress: ['{done} von {total}', '{done} of {total}'],
  oaOrdering: ['{done} von {total} bestellt', '{done} of {total} ordered'],
  oaRunning: ['Läuft', 'Running'],
  oaConfirm: ['Für höchstens {amount} abrufen', 'Fetch for at most {amount}'],
  oaConfirmMeasure: ['Für höchstens {amount} messen', 'Measure for at most {amount}'],
  omReportsThere: [
    '{done} von {total} {total, plural, one {Bericht} other {Berichten}} {done, plural, one {ist} other {sind}} da',
    '{done} of {total} {total, plural, one {report} other {reports}} {done, plural, one {is} other {are}} here',
  ],
  omKeywordsThere: [
    '{done} von {total} {total, plural, one {Keyword} other {Keywords}} {done, plural, one {ist} other {sind}} da',
    '{done} of {total} {total, plural, one {keyword} other {keywords}} {done, plural, one {is} other {are}} here',
  ],
  omMissing: [
    '{count, plural, one {# fehlt} other {# fehlen}}',
    '{count, plural, one {# missing} other {# missing}}',
  ],
  omRunning: [
    '{count, plural, one {# läuft} other {# laufen}}',
    '{count, plural, one {# running} other {# running}}',
  ],
  omBefore: ['Bisher berechnet', 'Charged so far'],
  omNext: ['Neuer Versuch, höchstens', 'New attempt, at most'],
  omNextFree: ['Neuer Versuch', 'New attempt'],
  omNothing: ['Nichts', 'Nothing'],
  omExtra: ['Kommt dazu', 'On top'],
  oaUnavailable: [
    'Im Moment lässt sich hier nichts abrufen. Der Datenanbieter ist nicht eingerichtet oder nicht freigegeben.',
    'Nothing can be fetched here right now. The data supplier is not set up or not enabled.',
  ],
  oaPart: [
    '{count, plural, one {# Bericht kann} other {# Berichte können}} gerade nicht abgerufen werden und bleiben hier stehen.',
    '{count, plural, one {# report} other {# reports}} cannot be fetched right now and will stay here.',
  ],
  oaStopBudget: [
    'Das Budget reicht nicht für alle Abrufe. {done} von {total} sind bestellt.',
    'The budget does not cover every fetch. {done} of {total} are ordered.',
  ],
  oaStopChanged: [
    'Der Preis hat sich geändert. {done} von {total} sind bestellt. Prüfe den neuen Preis.',
    'The price changed. {done} of {total} are ordered. Check the new price.',
  ],
  oaStopUnclear: [
    'Beim letzten Abruf fehlt die Bestätigung. {done} von {total} sind bestellt. Prüfe die Liste, bevor du weitermachst.',
    'The last fetch was not confirmed. {done} of {total} are ordered. Check the list before you continue.',
  ],
  oaProblem: ['Fehlende Daten konnten nicht geprüft werden.', 'Missing data could not be checked.'],
} as const
