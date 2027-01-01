export const marketReportMessages = {
  mrtSearchKeyword: ['Keyword oder URL suchen', 'Search keyword or URL'],
  mrtSearchDomain: ['Domain suchen', 'Search domain'],
  mrtSearchUrl: ['URL suchen', 'Search URL'],
  mrtSearchAnchor: ['Ankertext suchen', 'Search anchor text'],
  mrtSort: ['Reihenfolge', 'Order'],
  mrtOriginal: ['Reihenfolge des Berichts', 'Report order'],
  mrtDown: ['{name} · absteigend', '{name} · descending'],
  mrtUp: ['{name} · aufsteigend', '{name} · ascending'],
  mrtHits: [
    '{n, plural, one {# Treffer} other {# Treffer}} von {total, number}',
    '{n, plural, one {# match} other {# matches}} of {total, number}',
  ],
  mrtNone: ['Keine Treffer in diesem Bericht', 'No matches in this report'],
  mrtNoneHint: [
    'Ändere den Suchbegriff. Die Suche prüft nur die gespeicherten Zeilen und kostet nichts.',
    'Change the search term. The search only checks the saved rows and is free.',
  ],
  mrtClear: ['Suche löschen', 'Clear search'],
} as const

export type TableLabel = Extract<keyof typeof marketReportMessages, `mrtSearch${string}`>
