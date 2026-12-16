export const visitorVitalsMessages = {
  vvTrend: ['Tagesverlauf', 'Daily trend'],
  vvView: ['Messwerte anzeigen', 'Show measurements'],
  vvExtra: ['Weitere Messwerte', 'Other measurements'],
  vvSample: ['Messungen', 'Measurements'],
  vvStatus: ['Bewertung', 'Rating'],
  vvCount: [
    '{count, plural, one {# Messung} other {# Messungen}}',
    '{count, plural, one {# measurement} other {# measurements}}',
  ],
  vvCountUnknown: ['Anzahl unbekannt', 'Sample size unknown'],
  vvNone: ['Keine Messung', 'No measurements'],
  vvNoValue: ['Kein P75 verfügbar', 'P75 unavailable'],
  vvLegacy: [
    'Für diesen gespeicherten Stand gibt es nur Website-Werte. Tagesverlauf, Geräte und Messanzahl je Kennzahl fehlen.',
    'This saved report only contains site-wide values. Daily trends, devices and sample sizes by metric are unavailable.',
  ],
  vvDays: ['{metric} je Tag · P75', 'Daily {metric} · P75'],
  vvDevices: ['{metric} nach Gerät · P75', '{metric} by device · P75'],
  vvDayHint: [
    'Kalendertage in UTC. Der letzte Tag reicht bis zum Datenstand. Die Messanzahl je Tag ist unbekannt.',
    'Calendar days use UTC. The final day ends at the report time. Daily sample sizes are unknown.',
  ],
  vvDeviceHint: [
    'Die Gerätewerte gelten für den gesamten Zeitraum. Messungen ohne bekannte Geräteart sind hier nicht aufgeführt.',
    'Device values cover the entire period. Measurements without a known device type are omitted here.',
  ],
  vvDaysMissing: [
    'Der Tagesverlauf ist in diesem Bericht nicht verfügbar.',
    'The daily trend is unavailable in this report.',
  ],
  vvDaysEmpty: [
    'Für diesen Zeitraum liegen keine Tageswerte vor.',
    'There are no daily values for this period.',
  ],
  vvDevicesMissing: [
    'Die Aufschlüsselung nach Geräten ist in diesem Bericht nicht verfügbar.',
    'The device breakdown is unavailable in this report.',
  ],
  vvDevicesEmpty: [
    'In diesem Zeitraum wurde keine Geräteart mit Messwert erfasst.',
    'No device type with a measurement was recorded during this period.',
  ],
  vvMeaning: ['Was bedeuten P75 und die Punkte?', 'What do P75 and the scores mean?'],
  vvP75: [
    'P75 ist das 75. Perzentil der sortierten Messwerte. Es kann zwischen zwei Messwerten liegen. Für den gesamten Zeitraum wird P75 direkt aus den Einzelmessungen berechnet.',
    'P75 is the 75th percentile of the sorted readings. It can fall between two readings. The P75 for the full period is calculated directly from the individual measurements.',
  ],
  vvScore: [
    'Für die drei Core Web Vitals gibt es je bis zu 100 Punkte. Ein Messwert von null ergibt 100 Punkte. An der Grenze zu „Gut“ sind es 75, an der Grenze zu „Schlecht“ 50. Dazwischen und darüber sinkt die Punktzahl linear bis auf null. Für die Bewertung zählt der ungerundete Messwert.',
    'Each Core Web Vital is scored out of 100. A measurement of zero earns 100 points. The good threshold earns 75 and the poor threshold earns 50. The score falls linearly between thresholds and beyond them down to zero. The rating uses the unrounded measurement.',
  ],
  vvAll: ['Gesamte Website', 'Entire site'],
  vvScope: ['Web Vitals für', 'Web Vitals for'],
  vvPageLegacy: [
    'Für diese Seite fehlen Tagesverlauf, Geräte und Messanzahl je Kennzahl.',
    'Daily trends, devices and sample sizes by metric are unavailable for this page.',
  ],
  vvChoosePage: ['Website oder Seite auswählen', 'Select site or page'],
  vvFullPath: ['Vollständiger Seitenpfad', 'Full page path'],
  vvFetch: ['Seitenwerte abrufen', 'Fetch page metrics'],
  vvFetching: ['Seitenwerte werden abgerufen', 'Fetching page metrics'],
  vvBack: ['Zur Website-Ansicht', 'Back to site view'],
  vvBusy: [
    'Pro Verbindung ist nur ein Abruf gleichzeitig möglich. Versuche es gleich noch einmal.',
    'Only one request can run at a time for this connection. Try again shortly.',
  ],
  vvPageEmpty: [
    'Für diese Seite liegen im gewählten Zeitraum keine Messwerte vor.',
    'There are no measurements for this page in the selected period.',
  ],
} as const
