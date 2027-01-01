import { z } from 'zod'
import { ResearchFilter } from './research.ts'
import { QuoteDiscovery, RelatedMode, runLimits, RunNumber } from '../keyword-discovery.ts'
import { DataSupplier } from '../data-suppliers.ts'
import { MarketDomain } from '../market-domain.ts'
import { NewPhrase } from '../keyword-filters.ts'
import { PlaceCode } from '../market-places.ts'
import { placeText } from './keyword-data.ts'

// Buying more data for a research (docs/adr/0020-agent-access.md).
export const ResearchData = z.enum([
  'metrics',
  'related',
  'questions',
  'competitor',
  'ai_searches',
  'local_volume',
])
export type ResearchData = z.infer<typeof ResearchData>
const Methods = RelatedMode.exclude(['questions'])
export const researchMethods = Methods.options
export const ResearchPreview = z.strictObject({
  run: RunNumber.describe('Number of the research, as research_get lists it.'),
  data: ResearchData.describe(
    'metrics: search volume, difficulty, click price of found keywords. questions: Google questions with searches, up to 100 per term. related: more keywords around some of them. competitor: keywords a domain ranks for. ai_searches: what AI models search for to answer questions. local_volume: search volume of one town, one price for up to 1,000 keywords.',
  ),
  phrases: z
    .array(NewPhrase)
    .min(1)
    .max(runLimits.metricsPerOrder)
    .optional()
    .describe(
      'Keywords of the research to buy for. Left out without filter: all without figures (metrics, local_volume) or the seeds (related, questions, ai_searches).',
    ),
  filter: ResearchFilter.optional().describe('Instead of phrases.'),
  place: PlaceCode.optional().describe(placeText),
  domain: MarketDomain.optional().describe('Only competitor: whose keywords, such as rival.com.'),
  gap: z
    .boolean()
    .optional()
    .describe('Only competitor: true leaves out what the website ranks for itself.'),
  supplier: DataSupplier.optional().describe(
    'Only related and questions with two own accounts. For both, preview and confirm each supplier separately. Omit for the usual supplier.',
  ),
  methods: z
    .array(Methods)
    .min(1)
    .max(researchMethods.length)
    .optional()
    .describe(
      'Only related. related: what people search next. suggestions: longer phrases with the keyword. ideas: the same subject. related and suggestions if left out.',
    ),
  rows: z
    .int()
    .min(10)
    .max(1000)
    .optional()
    .describe('Only related, questions and competitor: most keywords per request. Fewer cost less.'),
  questions: z
    .array(z.string().trim().min(1).max(400))
    .min(1)
    .max(20)
    .optional()
    .describe('Only ai_searches: own questions instead of ones made from the keywords.'),
  thorough: z
    .boolean()
    .optional()
    .describe('Only ai_searches: three questions per keyword instead of one.'),
  fresh: z
    .boolean()
    .optional()
    .describe(
      'Only metrics and local_volume: true buys again although figures of the last 30 days are stored. A person has to approve that.',
    ),
})
export type ResearchPreview = z.infer<typeof ResearchPreview>
// What is stored with the preview: the chosen keywords themselves, so that a person approves
// exactly those.
export const ResearchDataOrder = z.strictObject({
  run: RunNumber,
  fresh: z.boolean(),
  wish: QuoteDiscovery,
})
export type ResearchDataOrder = z.infer<typeof ResearchDataOrder>
