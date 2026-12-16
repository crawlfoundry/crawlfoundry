import type { Translate } from './messages.ts'
import type { Tile } from './overview-data.ts'

// Fixed alpenrad.de examples from the overview design. These never enter the query cache.
export function exampleTiles(t: Translate) {
  return {
    rankings: {
      value: 142,
      unit: t('ovTop', { total: 318 }),
      change: 9,
      rows: [
        ['e-bike leasing rechner', t('ovRank', { number: 5 }), 'teal'],
        ['kinderfahrrad 20 zoll', t('ovRank', { number: 13 }), 'teal'],
        ['fahrrad inspektion kosten', t('ovRank', { number: 11 }), 'red'],
      ],
    },
    audit: {
      value: 23,
      unit: t('findings'),
      rows: [
        [t('ovServer'), '4 URLs', 'red'],
        [t('ovRedirects'), '18 URLs', 'red'],
        [t('ovNoindex'), '24 URLs', 'red'],
      ],
    },
    keywords: {
      value: 20,
      unit: t('ovLists', { count: 5 }),
      rows: [
        [t('ovLive'), 14, 'teal'],
        [t('ovPlanned'), 2, 'amber'],
        [t('ovOpen'), 4],
      ],
    },
    competition: {
      value: 3,
      unit: t('ovRivals'),
      rows: [
        ['radhaus-lindner.de', t('ovAhead'), 'amber'],
        ['zweirad-sommer.de', t('ovLeading'), 'teal'],
        ['velo-magazin.de', t('ovShared')],
      ],
    },
    visibility: {
      value: 9,
      unit: t('ovPrompts'),
      change: 1,
      rows: [
        ['ChatGPT', 5],
        ['Gemini', 3],
        ['Perplexity', 1],
      ],
    },
    backlinks: {
      value: 1842,
      unit: t('ovReferrals', { count: 312 }),
      change: 14,
      rows: [
        ['radsport-verband-bayern.de', t('blNew').toLowerCase(), 'teal'],
        ['toelzer-kurier.de', t('blNew').toLowerCase(), 'teal'],
        ['velo-magazin.de', t('blLost').toLowerCase(), 'red'],
      ],
    },
  } satisfies Record<string, Tile>
}
export const exampleAuditTrend = [54, 50, 48, 45, 50, 54, 51, 53, 52, 49, 55, 56]
export const exampleRankingTrend = [46, 53, 57, 62, 59, 58, 53, 48, 50, 48, 44, 47]
