// Measuring a stored grid right below its map.
export const areaNowMessages = {
  anLabel: ['Jetzt messen', 'Measure now'],
  anKeywords: ['Keywords für diese Messung', 'Keywords for this measurement'],
  anSome: [
    '{count} von {total, plural, one {# Keyword} other {# Keywords}}',
    '{count} of {total, plural, one {# keyword} other {# keywords}}',
  ],
  anAll: [
    '{total, plural, one {# Keyword} other {# Keywords}}',
    '{total, plural, one {# keyword} other {# keywords}}',
  ],
  anTakeAll: ['Alle auswählen', 'Select all'],
  anTakeNone: ['Keine auswählen', 'Select none'],
  anBoth: ['Beide', 'Both'],

  anBuy: ['Für höchstens {price} messen', 'Measure for at most {price}'],
  anPricing: ['Preis wird berechnet', 'Calculating the price'],
  anDetails: ['Preis im Einzelnen', 'Price in detail'],
  anChecks: ['{count, number} × {price}', '{count, number} × {price}'],
  anCount: [
    '{count, plural, one {# Abfrage} other {# Abfragen}}',
    '{count, plural, one {# lookup} other {# lookups}}',
  ],
  anUntil: ['gültig bis {time}', 'valid until {time}'],
  anFree: ['{rest} verfügbar', '{rest} available'],
  anFreeToday: ['heute noch {rest}', '{rest} left today'],
  anLater: ['Startet um {time} Uhr', 'Starts at {time}'],

  anRenew: ['Preis neu holen', 'Get a new price'],
  anExpired: ['Der Preis ist abgelaufen', 'The price has expired'],
  anExpiredNote: [
    'Er galt fünf Minuten. Ein neuer kostet nichts.',
    'It was valid for five minutes. A new one costs nothing.',
  ],
  anChanged: ['Preis oder Raster haben sich geändert', 'The price or the grid has changed'],
  anChangedNote: ['Hol den Preis neu und prüf ihn.', 'Get the price again and check it.'],
  anChoose: ['Wähle mindestens ein Keyword', 'Choose at least one keyword'],
  anChooseNote: ['Dann steht hier der Preis.', 'Then the price appears here.'],
  anShort: ['Das Guthaben reicht nicht', 'The balance is not enough'],
  anShortNote: [
    '{rest} verfügbar, bis zu {price} nötig. Weniger Keywords kosten weniger.',
    '{rest} available, up to {price} needed. Fewer keywords cost less.',
  ],
  anUnpriced: ['Messen ist gerade nicht möglich', 'Measuring is not possible right now'],
  anUnpricedNote: [
    'Für diese Messung gibt es zurzeit keinen Preis.',
    'There is no price for this measurement right now.',
  ],
  anFailed: ['Das hat nicht geklappt', 'That did not work'],

  anNoGrid: ['Hierzu gibt es kein gespeichertes Raster', 'No stored grid belongs to this'],
  anNoGridNote: [
    'Mit einem Raster misst du jederzeit von hier aus neu.',
    'With a grid you can measure again from here at any time.',
  ],
  anAddGrid: ['Raster anlegen', 'Add a grid'],

  anStarting: ['Messung startet gleich', 'Measurement starts in a moment'],
  anRunning: ['Messung läuft', 'Measurement is running'],
  anPlanned: ['Messung nach Zeitplan läuft', 'Scheduled measurement is running'],
  anProgress: ['{done, number} von {total, number}', '{done, number} of {total, number}'],
  anAtMost: ['höchstens {price}', 'at most {price}'],
  anLeave: [
    'Du kannst die Seite verlassen. Nicht gemessene Punkte werden nicht berechnet.',
    'You can leave this page. Points not measured are not charged.',
  ],
  anLeaveOwn: [
    'Du kannst die Seite verlassen. Das Ergebnis erscheint hier.',
    'You can leave this page. The result appears here.',
  ],

  anReady: ['Messung fertig', 'Measurement finished'],
  anPartial: [
    'Messung fertig, {done, number} von {total, number} Punkten',
    'Measurement finished, {done, number} of {total, number} points',
  ],
  anUntouched: ['Zeitplan unverändert', 'schedule unchanged'],
  anShow: ['Ergebnis ansehen', 'View the result'],
  anAgain: ['Neu messen', 'Measure again'],
} satisfies Record<string, readonly [string, string]>
