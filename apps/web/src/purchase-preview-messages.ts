// The purchase preview shared by the purchase dialogs of every area.
export const purchasePreviewMessages = {
  ppAtMost: ['höchstens', 'at most'],
  ppAtMostPrice: ['höchstens {price}', 'at most {price}'],
  ppProviderCost: ['Anbieterkosten', 'Provider cost'],
  ppLine: [
    '{label} · {count, number}\u00a0×\u00a0{price}',
    '{label} · {count, number}\u00a0×\u00a0{price}',
  ],
  ppLineUpTo: [
    '{label} · bis {count, number}\u00a0×\u00a0{price}',
    '{label} · up to {count, number}\u00a0×\u00a0{price}',
  ],
  ppLineThousand: [
    '{label} · {count, number} zu\u00a0{price} je\u00a01.000',
    '{label} · {count, number} at\u00a0{price} per\u00a01,000',
  ],
  ppLineThousandUpTo: [
    '{label} · bis {count, number} zu\u00a0{price} je\u00a01.000',
    '{label} · up to {count, number} at\u00a0{price} per\u00a01,000',
  ],
  ppLineCount: ['{label} · {count, number}', '{label} · {count, number}'],
  ppLineCountUpTo: ['{label} · bis {count, number}', '{label} · up to {count, number}'],
  ppUpTo: ['bis\u00a0{price}', 'up to\u00a0{price}'],
  ppBaseFee: ['Grundgebühr', 'Base fee'],
  ppProtection: ['Schutz vor gekürzten Listen', 'Protection against shortened lists'],
  ppRecheck: ['Zweite Messung', 'Second measurement'],
  ppRecheckNote: [
    'Fehlt ein Keyword plötzlich, wird es einmal nachgemessen. Der Höchstbetrag enthält diese zweite Messung.',
    'If a keyword is suddenly missing, it is measured once more. The maximum includes this second measurement.',
  ],
  ppReused: [
    'Bereits vorhanden · {count, plural, one {ein Keyword} other {# Keywords}}',
    'Already available · {count, plural, one {one keyword} other {# keywords}}',
  ],
  ppFree: ['kostenlos', 'free'],
  ppPayer: ['Zahler', 'Paid by'],
  ppBalanceOf: ['Guthaben von {name}', 'Balance of {name}'],
  ppOwnAccess: ['Eigener Anbieterzugang', 'Own provider access'],
  ppProviderMaximum: ['Höchstens beim Anbieter', 'Maximum at the provider'],
  ppValid: ['Preis gültig bis', 'Price valid until'],
  ppTime: ['{time} Uhr', '{time}'],
  ppExpired: ['abgelaufen', 'expired'],
  ppUnpriced: [
    'Der Preis in Euro fehlt gerade. Ohne ihn lässt sich nichts kaufen.',
    'The price in euro is missing right now. Nothing can be bought without it.',
  ],
  ppRenew: ['Preis neu berechnen', 'Calculate the price again'],
} satisfies Record<string, readonly [string, string]>
