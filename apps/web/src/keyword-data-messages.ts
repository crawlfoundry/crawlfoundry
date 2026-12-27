// Fetching figures while two suppliers are connected. No supplier is named here.
export const keywordDataMessages = {
  kdoMissing: [
    '{count, plural, one {# fehlenden Wert holen} other {# fehlende Werte holen}}',
    '{count, plural, one {Get # missing value} other {Get # missing values}}',
  ],
  kdoCompare: ['Zum Vergleich weitere Werte holen', 'Get further values to compare'],
  kdoRefresh: ['Aktualisieren', 'Refresh'],
  kdoCompareTitle: ['Weitere Werte zum Vergleich holen', 'Get further values to compare'],
  kdoReplaces: ['Ersetzt die Werte vom {date}.', 'Replaces the values from {date}.'],
  kdoStays: ['Bleibt erhalten · Werte vom {date}', 'Stays · values from {date}'],
  kdoRunning: ['Wird geholt', 'Being fetched'],
  kdoFetchFor: ['Holen für höchstens {price}', 'Get for at most {price}'],
  kdoFigures: ['Kennzahlen', 'Metrics'],
  kdoGaps: ['Fehlende Werte ergänzen', 'Fill missing values'],
  kdoGapsDone: ['Fehlende Werte ergänzt', 'Missing values filled'],
  kdoMarkup: ['Zuzüglich {percent, number} % Aufschlag.', 'Plus a {percent, number}% markup.'],
  kdoUnits: [
    'Höchstens {units, number} Punkte zu {price} je 1.000.',
    'At most {units, number} credits at {price} per 1,000.',
  ],
  kdoNoGaps: ['Ohne Lücken kostet es nichts.', 'Without gaps it costs nothing.'],
  kdoUnknown: [
    '{count, number} zuletzt ohne Daten, deshalb nicht erneut angefragt',
    '{count, number} had no data lately and are not asked for again',
  ],
  kdoGapsOpen: [
    'Die Kennzahlen werden geholt. Fehlende Werte werden nicht ergänzt, dafür wurde nichts berechnet.',
    'The metrics are being fetched. Missing values are not filled and nothing was charged for that.',
  ],
  kdoGapsLimit: [
    'Fehlende Werte werden dieses Mal nicht ergänzt.',
    'Missing values are not filled this time.',
  ],
  kdoOther: ['Suchergebnisse abrufen', 'Get search results'],
  // The receipt in the list of data requests.
  kdoWithValues: ['Mit Werten', 'With values'],
  kdoOf: ['{delivered, number} von {asked, number}', '{delivered, number} of {asked, number}'],
  kdoPaid: ['Bezahlt', 'Paid'],
  kdoAccount: ['Über dein Konto bei {supplier}', 'Through your account at {supplier}'],
  kdoNoData: ['Keine Daten', 'No data'],
  kdoNoDataText: [
    '{count, plural, one {# Keyword} other {# Keywords}}. Wir bieten sie {days} Tage lang nicht noch einmal an.',
    '{count, plural, one {# keyword} other {# keywords}}. They are not offered again for {days} days.',
  ],
  kdoHeld: ['Reserviert bis zur Klärung', 'Reserved until resolved'],
  kdoReason: ['Grund', 'Reason'],
  kdoWhy_unavailable: ['Gerade nicht erreichbar.', 'Not reachable right now.'],
  kdoWhy_busy: ['Gerade ausgelastet.', 'Busy right now.'],
  kdoWhy_refused: [
    'Der Zugang wurde abgelehnt. Der Betreiber muss ihn prüfen.',
    'The access was refused. The operator has to check it.',
  ],
  kdoWhy_balance: [
    'Das Konto hat keine Punkte mehr. Der Betreiber muss es aufladen.',
    'The account has no credits left. The operator has to top it up.',
  ],
  kdoWhy_lost_answer: [
    'Die Antwort ging verloren. Der Abruf wurde ausgeführt und nicht wiederholt.',
    'The answer was lost. The request was carried out and not repeated.',
  ],
  kdoWhy_first_failed: [
    'Der erste Abruf brachte keine Werte. Deshalb gab es nichts zu ergänzen.',
    'The first request brought no values. So there was nothing to fill.',
  ],
  kdoWhy_revoked: ['Das Recht zum Kaufen ist erloschen.', 'The right to buy ended.'],
} as const
