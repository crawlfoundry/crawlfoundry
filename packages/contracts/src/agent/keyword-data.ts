import { z } from 'zod'
import { Id } from './common.ts'
import { KeywordFilter } from './keywords.ts'
import { TrackingDefaults } from '../settings.ts'
import { RankDepth } from '../keyword-orders.ts'
import { bulkLimit, importLimit, KeywordId, Market, Phrase } from '../keywords.ts'
import { LocalVolumeSource, QuoteLocalVolume } from '../local-volume.ts'
import { PlaceCode } from '../market-places.ts'

// Buying figures for saved keywords (docs/adr/0020-agent-access.md).
const Data = z.enum(['metrics', 'positions'])
export const KeywordDataChoice = z.enum([...Data.options, 'local_volume'])
export const placeText = 'Code of the town for local_volume, from research_ideas (view towns).'
const depthFits = (v: {
  data?: z.infer<typeof KeywordDataChoice> | undefined
  depth?: number | null | undefined
}) => (v.data ?? 'metrics') === 'positions' || !v.depth
const phrases = z.array(Phrase).min(1).max(importLimit)
export const KeywordDataPreview = z.strictObject({
  device: TrackingDefaults.shape.device
    .optional()
    .describe('Device for new keywords, defaults to the website setting.'),
  location: TrackingDefaults.shape.place
    .optional()
    .describe('Location for new keywords, null for nationwide.'),
  phrases: phrases
    .optional()
    .describe(
      'Any search terms, instead of keywordIds. Those not saved yet become keywords with the purchase, using the selected device and location. The preview saves nothing.',
    ),
  market: Market.shape.market
    .optional()
    .describe('Only with phrases. The country of the website if left out, language alike.'),
  language: Market.shape.language.optional(),
  keywordIds: z
    .array(Id)
    .min(1)
    .max(bulkLimit)
    .optional()
    .describe('Saved keywords. Leave out to choose them with filter or phrases.'),
  filter: KeywordFilter.optional().describe('{"focus":"buyable"} chooses the ones without figures.'),
  data: KeywordDataChoice.optional().describe(
    'metrics: search volume, difficulty, click price. positions: a current search result page. local_volume: search volume of one town, one price for up to 1,000 keywords of one country and language. metrics if left out.',
  ),
  place: PlaceCode.optional().describe(placeText),
  depth: RankDepth.optional().describe(
    'Results per search for positions, website default or 10 if left out.',
  ),
  fresh: z
    .boolean()
    .optional()
    .describe('true buys again although current values are stored. A person has to approve that.'),
})
export type KeywordDataPreview = z.infer<typeof KeywordDataPreview>
// Phrases nobody saved yet. The purchase saves them as keywords.
export const NewPhrases = z.strictObject({
  market: Market.shape.market,
  language: Market.shape.language,
  phrases,
  // Old previews always created national desktop keywords.
  device: TrackingDefaults.shape.device.optional(),
  location: TrackingDefaults.shape.place.optional(),
})
export type NewPhrases = z.infer<typeof NewPhrases>
// What is stored with the preview: the chosen keywords themselves, so that a person
// approves exactly those.
export const KeywordDataOrder = z
  .strictObject({
    data: Data,
    depth: RankDepth.nullable(),
    fresh: z.boolean(),
    ids: z.array(KeywordId).max(bulkLimit),
    add: NewPhrases.optional(),
  })
  .refine(depthFits)
  .refine(({ ids, add }) => ids.length > 0 || add !== undefined)
export type KeywordDataOrder = z.infer<typeof KeywordDataOrder>
// The same for the search volume of a town, of saved keywords or phrases of a research.
export const LocalVolumeWish = QuoteLocalVolume.omit({ refresh: true }).extend({
  fresh: z.boolean(),
  source: z.discriminatedUnion('kind', [LocalVolumeSource.options[0], LocalVolumeSource.options[3]]),
  add: NewPhrases.optional(),
})
export type LocalVolumeWish = z.infer<typeof LocalVolumeWish>
