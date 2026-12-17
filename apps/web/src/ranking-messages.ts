export const rankingMessages = {
  rnChanges: ['URL-Wechsel', 'URL changes'],
  rnSavedResults: ['Gespeicherte Suchergebnisse', 'Saved search results'],
  rnDepth: ['Alle Suchtiefen', 'All search depths'],
  rnDepthValue: ['Bis Platz {n}', 'Through position {n}'],
  rnPeriodEmpty: ['Keine Messung in diesem Zeitraum.', 'No readings in this period.'],
  rnHistoryLimit: [
    'Bis zu 5.000 Messungen im gewählten Zeitraum',
    'Up to 5,000 readings in the selected period',
  ],
  rnMore: ['Mehr anzeigen', 'Show more'],
  rnSwitch: ['Zielseite gewechselt', 'Landing page changed'],
  rnStale: ['Messung außerhalb des Zeitraums', 'Reading outside the period'],
  rnFirst: ['Erste Messung fehlt', 'No initial reading'],
  rnMultiple: [
    'Mehrere eigene Seiten im selben Suchergebnis',
    'Several of your pages in the same results',
  ],
  rnCannibal: [
    'Prüfe, ob die Seiten dieselbe Suchabsicht bedienen. Mehrere Treffer allein belegen keine Keyword-Kannibalisierung.',
    'Check whether the pages serve the same search intent. Multiple results alone do not prove keyword cannibalization.',
  ],
} as const
