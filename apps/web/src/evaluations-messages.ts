export const evaluationMessages = {
  evBuy: ['Für höchstens {price} laden', 'Load for at most {price}'],
  evLoad: ['Laden', 'Load'],
  evFee: ['{item}, Grundpreis je Abruf', '{item}, base price per request'],
  evReused: [
    'Vorhanden seit {date} · {count, plural, one {ein Wert} other {# Werte}}',
    'Available since {date} · {count, plural, one {one value} other {# values}}',
  ],
  evBilled: [
    'Der Abruf wird auch berechnet, wenn es für einen Teil keine Werte gibt.',
    'The request is charged even if there are no values for a part of it.',
  ],
  evCurrent: ['Alles ist aktuell', 'Everything is up to date'],
  evCurrentHint: [
    'Die Werte vom {date} sind noch frisch. Du musst nichts kaufen.',
    'The values from {date} are still fresh. There is nothing to buy.',
  ],
  evAgain: ['Trotzdem neu laden', 'Load again anyway'],
  evOnWay: ['Schon unterwegs', 'Already on its way'],
  evOnWayHint: [
    'Ein laufender Abruf holt genau diese Werte. Sie erscheinen hier von allein.',
    'A running request fetches exactly these values. They appear here by themselves.',
  ],
  evPartOnWay: [
    'Ein Teil ist schon unterwegs und nicht im Preis enthalten.',
    'A part is already on its way and not included in the price.',
  ],
  evStepChoice: ['Auswahl', 'Choice'],
  evStepOptions: ['Angaben', 'Details'],
  evStepPrice: ['Preis', 'Price'],
  evFirst: [
    'Der Preis erscheint hier, sobald alles ausgewählt ist.',
    'The price appears here once everything is chosen.',
  ],
  evRuns: ['Wird geladen', 'Loading'],
  evRunsHint: [
    'Das dauert meist wenige Minuten. Du kannst die Seite verlassen.',
    'This usually takes a few minutes. You can leave this page.',
  ],
  evDone: ['Fertig geladen', 'Loaded'],
  evPartly: ['Nur zum Teil geladen', 'Only partly loaded'],
  evFailed: ['Der Abruf ist fehlgeschlagen', 'The request failed'],
  evCancelled: ['Der Abruf wurde abgebrochen', 'The request was cancelled'],
  evExpired: ['Der Abruf wurde nicht ausgeführt', 'The request was not carried out'],
  evUnresolved: ['Der Abruf ist ungeklärt', 'The request is unresolved'],
  evAtMost: ['höchstens {price}', 'at most {price}'],
  evSelection: ['Auswahl', 'Selection'],
  evSelected: ['{count} ausgewählt', '{count} selected'],
  evTrash: ['In den Papierkorb', 'Move to trash'],
  evTrashed: [
    '{count, plural, one {Ein Eintrag} other {# Einträge}} im Papierkorb',
    '{count, plural, one {One entry} other {# entries}} in the trash',
  ],
  evUndo: ['Rückgängig', 'Undo'],
  evRefused: [
    'Diese Werte dürfen nach den Bedingungen ihres Kaufs nicht als Datei weitergegeben werden.',
    'The terms of their purchase do not allow these values to be passed on as a file.',
  ],
} as const
