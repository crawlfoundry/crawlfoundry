export const marketSeriesMessages = {
  dsTitle: ['Domain-Zeitpläne', 'Domain schedules'],
  dsRuns: ['Abrufe', 'Runs'],
  dsStepDates: ['Termine', 'Dates'],
  dsStepConsent: ['Termine und Zustimmung', 'Dates and consent'],
  dsNew: ['Regelmäßige Domainanalyse planen', 'Schedule recurring domain analysis'],
  dsIntro: [
    'Jeder Termin ruft einen neuen Domainstand ab. Deine Keyword-Kampagnen bleiben unverändert. Die Vorschau ist kostenlos.',
    'Each check requests a fresh domain snapshot. Your keyword campaigns stay unchanged. Previewing a schedule is free.',
  ],
  dsAll: ['Alle Domain-Zeitpläne für {site}', 'All domain schedules for {site}'],
  dsUnavailable: [
    'Für diese Domain und Marktauswahl ist kein regelmäßiger Abruf verfügbar.',
    'Scheduled requests are unavailable for this domain and market.',
  ],
  dsEmpty: ['Noch kein Domain-Zeitplan.', 'No domain schedules yet.'],
  dsEdit: ['Zeitplan ändern', 'Edit schedule'],
  dsReplace: [
    'Mit der Bestätigung endet der bisherige Zeitplan. Bereits versandte Aufträge können noch Kosten verursachen. Das neue Gesamtbudget gilt zusätzlich.',
    'Confirming ends the previous schedule. Requests already sent may still incur charges. The new total budget applies separately.',
  ],
  dsRows: ['Max. Zeilen pro Abruf', 'Max. rows per request'],
  dsRowLimit: ['Bis zu {rows, number} Zeilen je Termin', 'Up to {rows, number} rows per check'],
  dsRowsInvalid: [
    'Gib eine ganze Zahl von 1 bis {max, number} ein.',
    'Enter a whole number from 1 to {max, number}.',
  ],
  dsDateInvalid: ['Wähle einen zukünftigen Termin in UTC.', 'Choose a future time in UTC.'],
  dsInvalid: [
    'Prüfe die Zeilenzahl und das Startdatum. Alle Termine müssen innerhalb der Tariflaufzeit liegen. Wähle bei Bedarf weniger Termine.',
    'Check the row count and start date. All checks must fall within the rate validity period. Choose fewer checks if necessary.',
  ],
  dsPreview: ['Termine und Preis prüfen', 'Review dates and price'],
  dsDates: ['Termine in UTC', 'Scheduled checks in UTC'],
  dsTerms: [
    'Wir prüfen das Tagesbudget vor jedem Abruf. Auch Teillieferungen zählen. Verpasste Termine entfallen. Beim Fortsetzen zählen frühere Aufträge weiter zum Gesamtbudget.',
    'We check the daily budget before each request. Partial deliveries count. Missed checks are skipped. Earlier requests still count towards the total budget when you resume.',
  ],
  dsChanged: [
    'Prüfe den aktuellen Zeitplan und die offenen Aufträge, bevor du erneut bestätigst.',
    'Review the current schedule and pending requests before confirming again.',
  ],
  dsComplete: ['Keine weiteren Termine', 'No more checks'],
  dsSaved: ['Änderung gespeichert', 'Changes saved'],
  dsBudget: ['Gesamtlimit für alle Termine', 'Total limit for all checks'],
  dsReplaceConfirm: [
    'Bisherigen Zeitplan kostenpflichtig ersetzen',
    'Replace existing schedule with paid schedule',
  ],
  dsResumeConfirm: ['Kostenpflichtige Fortsetzung bestätigen', 'Confirm paid resumption'],
} as const
