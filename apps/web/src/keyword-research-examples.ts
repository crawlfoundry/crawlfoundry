import type { Idea } from './keyword-research-data.ts'
import type { Translate } from './messages.ts'

// The isolated sample comes from the Alpenrad keyword, database and questions views.
export const sample = 'e-bike leasing'
export const examples = [
  [sample, 'krExampleTerms'],
  ['fahrradträger anhängerkupplung', 'krExampleRack'],
  ['wie oft fahrradkette ölen', 'krExampleGuide'],
  ['lastenrad förderung bayern', 'krExampleService'],
] as const

const topics = [
  'krExampleTopic1',
  'krExampleTopic2',
  'krExampleTopic3',
  'krExampleTopic4',
  'krExampleTopic5',
  'krExampleTopic6',
] as const
const terms = [
  ['dienstrad leasing', 14800, 58, 340, 'commercial', null, 1],
  ['e-bike leasing arbeitnehmer', 8100, 46, 295, 'commercial', null, 1],
  ['dienstrad kosten arbeitnehmer', 3600, 41, 185, 'informational', 18, 1],
  ['e-bike leasing gehaltsumwandlung', 2400, 39, 210, 'informational', 12, 1],
  ['e-bike leasing nachteile', 2300, 33, 90, 'informational', null, 1],
  ['e-bike leasing rechner', 6600, 42, 220, 'transactional', 5, 2],
  ['dienstrad rechner', 4400, 40, 195, 'transactional', 9, 2],
  ['dienstrad rechner brutto netto', 1900, 31, 140, 'transactional', null, 2],
  ['e-bike leasing arbeitgeber', 3600, 52, 410, 'commercial', 14, 3],
  ['dienstrad anbieter vergleich', 1300, 47, 520, 'commercial', null, 3],
  ['e-bike leasing kleine unternehmen', 720, 36, 380, 'commercial', null, 3],
  ['e-bike leasing privat', 4400, 40, 260, 'commercial', 21, 4],
  ['e-bike leasing ohne arbeitgeber', 1600, 34, 230, 'commercial', null, 4],
  ['e-bike leasing selbstständige', 2900, 37, 310, 'commercial', 8, 5],
  ['e-bike leasing übernahme nach 3 jahren', 1900, 27, 70, 'informational', null, 6],
  ['e-bike leasing kündigen', 880, 24, 60, 'informational', null, 6],
] as const
const database = [
  ['fahrradträger anhängerkupplung test', 14800, 57, 140, 'commercial', 22],
  ['gravelbike test', 12100, 44, 70, 'commercial', 4],
  ['fahrrad inspektion kosten', 5400, 26, 120, 'informational', 11],
  ['kinderfahrrad 20 zoll', 18100, 48, 90, 'transactional', 13],
] as const
export const sampleSuggestions = [
  [database[1], 'krSampleNear', 'teal'],
  [terms[1], 'krGap', 'amber'],
  [database[3], 'krSamplePage', 'neutral'],
  [database[2], 'krSampleDrop', 'red'],
] as const
export const sampleRival = { domain: 'radhaus-lindner.de', rank: 6 }
const questions = [
  ['wie funktioniert e-bike leasing', 'sampleAuto', 2400, 31],
  ['lohnt sich e-bike leasing', 'sampleAuto', 1900, 34],
  ['was passiert mit dem leasing e-bike bei kündigung', 'sampleAuto', 720, 22],
  ['kann man ein e-bike privat leasen', 'sampleAuto', 590, 27],
  ['welche e-bikes kann man leasen', 'sampleAuto', 480, 25],
  ['wer zahlt die versicherung beim dienstrad', 'sampleAuto', 320, 19],
  ['was kostet ein leasing e-bike nach 36 monaten', 'sampleAI', 260, 21],
  ['wie viel spart man beim e-bike leasing wirklich', 'sampleAI', null, null],
  ['darf der arbeitgeber e-bike leasing ablehnen', 'sampleAI', null, null],
  ['e-bike leasing oder kaufen bei kurzarbeit', 'sampleAI', null, null],
] as const

export function sampleRows(phrase: string, questionsOnly: boolean, t: Translate): Idea[] {
  // The reference provides these two seeds but no paid measurements for them.
  if (phrase === examples[2][0] || (phrase === examples[3][0] && !questionsOnly))
    return [{ id: 'seed', phrase, source: 'sample' }]
  if (questionsOnly)
    return phrase !== sample
      ? []
      : questions.map(([phrase, source, volume, difficulty], i) => ({
          id: 'q' + i,
          phrase,
          source,
          volume,
          difficulty,
        }))
  const rows =
    phrase === sample || phrase === terms[1][0]
      ? terms
      : database.filter(([term]) => term.includes(phrase))
  return rows
    .map(([phrase, volume, difficulty, minor, intent, position, topic], index): Idea => {
      const label = topic && topics[topic - 1]
      const sampleReason =
        phrase === terms[0][0] ? 'krGap' : sampleSuggestions.find(([[name]]) => name === phrase)?.[1]
      return {
        id: (topic ? 'k' : 'd') + (index + 1),
        source: 'sample',
        ...(sampleReason && { sampleReason }),
        ...(phrase === terms[1][0] && { rival: sampleRival }),
        phrase,
        volume,
        difficulty,
        cpc: { minor, currency: 'EUR' as const },
        intent,
        position,
        ...(label && { topic: t(label) }),
      }
    })
    .filter((row) => phrase !== terms[1][0] || row.phrase === phrase)
    .toSorted((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
}
export const sampleTrend = [41, 44, 68, 72, 63, 58, 55, 52, 54, 49, 47, 51]
export const calculatorResults = [
  ['dienstrad-kompass.de', 'Dienstrad-Leasing 2026: So funktioniert es', 81],
  ['leasingrad24.de', 'E-Bike Leasing für Arbeitnehmer und Arbeitgeber', 74],
  ['radfinanz.de', 'E-Bike leasen: Kosten, Rechner, Anbieter', 68],
  ['velo-magazin.de', 'Lohnt sich E-Bike Leasing? Der große Vergleich', 77],
  ['alpenrad.de', 'E-Bike Leasing bei Alpenrad: Rechner und Beratung', 46],
  ['firmenrad-check.de', 'Die 9 wichtigsten Leasing-Anbieter im Test', 59],
  ['zweirad-ratgeber.de', 'Leasing oder Kauf: Was ist günstiger?', 52],
  ['bikeflotte.com', 'Fahrradleasing für Unternehmen', 63],
  ['pedalwerk.de', 'E-Bike Leasing: Vorteile und Nachteile', 44],
  ['e-rad-portal.de', 'Leasingrechner für E-Bikes', 39],
] as const
