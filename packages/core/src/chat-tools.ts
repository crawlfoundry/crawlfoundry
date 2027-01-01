import { z } from 'zod'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { ChatFields, ChatPayload, StudyCard, type ChatReason } from '@crawlfoundry/contracts/chat'
import { KeywordDataQuoteRequest } from '@crawlfoundry/contracts/data-suppliers'
import { QuoteRequest } from '@crawlfoundry/contracts/keyword-orders'
import { MeasureRequest } from '@crawlfoundry/contracts/rankings'
import type { chat } from '@crawlfoundry/database'
import { appPaths, sitePaths } from './addresses.ts'
import type { ChatChannel } from './agent-catalog.ts'
import { displayOf, drawnQueries } from './chat-displays.ts'
import { capabilities } from './capabilities/index.ts'
import { ownForms, ownTools } from './capabilities/own.ts'
import { readable } from './capabilities/registry.ts'
import { Fault } from './fault.ts'
import type { ToolCall, ToolSpec } from './providers/agent-models.ts'

const areas = AgentArea.options
const views = Object.entries(sitePaths).filter(
  (pair): pair is [string, string] => typeof pair[1] === 'string',
)
export function chatAddress(path: { org: string; site: string }, name: string) {
  const view = views.find(([key]) => key === name)
  if (!view) throw new Fault('invalid_request')
  return appPaths.workspace(path.org, path.site, view[1])
}

const selection = {
  measure: MeasureRequest,
  keywords: QuoteRequest,
  data: KeywordDataQuoteRequest,
}
const read = z.strictObject({ id: z.string().max(100), input: ChatFields.default({}) })
const show = read.extend({
  id: z.enum([...drawnQueries, 'competitors.study_detail', 'competitors.study_pages', 'study']),
})
const task = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(4000),
})
const offer = z.strictObject({
  product: z.enum(['measure', 'keywords', 'data']),
  selection: ChatFields,
})
const ask = z.strictObject({ question: z.string().trim().min(1).max(2000) })
const open = z.strictObject({ view: z.string() })
const schema = (schema: z.ZodObject) => z.toJSONSchema(schema, { io: 'input' })
const tools = (): ToolSpec[] => [
  ...ownTools('chat', areas),
  {
    name: 'show',
    description:
      'Show the person the figures of a query as a display with its own source. Give the query id and input. For study actions use id study, input {id,idea?,intent} with intent comparison, pages, evidence, repeat, cancel, notices, export, data, wording, target or task. Use the strategy ID for target and task. Only the person may act.',
    parameters: schema(show),
  },
  {
    name: 'open_view',
    description: 'Offer a website view. Never navigate automatically.',
    parameters: schema(z.strictObject({ view: z.enum(views.map(([name]) => name)) })),
  },
  {
    name: 'propose_task',
    description: 'Suggest an unsaved task. Only the person can create it.',
    parameters: schema(task),
  },
  {
    name: 'propose_purchase',
    description:
      'Suggest only. measure takes {selection:{ids:[keyword UUIDs]},depth:100}, keywords takes {kind,depth,targets:[{id,version}],fresh}, data takes {selection,source:"leading",fillGaps,fresh}. Never invent task text, provide a price or order.',
    parameters: schema(offer),
  },
  {
    name: 'ask_back',
    description: 'End with a question to clarify the request.',
    parameters: schema(ask),
  },
]
let specs: ToolSpec[] | undefined
export function chatTools() {
  return (specs ??= tools())
}

// Only known figures and labels cross this boundary.
const containers = new Set([
  'items',
  'rows',
  'run',
  'summary',
  'totals',
  'stats',
  'metrics',
  'current',
  'previous',
  'period',
  'compare',
  'coverage',
  'issues',
  'pages',
  'keywords',
  'results',
  'series',
  'points',
  'groups',
  'distribution',
  'findings',
  'counts',
  'changes',
  'positions',
  'devices',
  'days',
  'data',
  'trend',
  'values',
  'details',
])
const metrics = new Set([
  'number',
  'version',
  'status',
  'findings',
  'pageLimit',
  'complete',
  'total',
  'count',
  'known',
  'unmeasured',
  'clicks',
  'impressions',
  'ctr',
  'position',
  'averagePosition',
  'rank',
  'volume',
  'searchVolume',
  'difficulty',
  'competition',
  'visits',
  'visitors',
  'sessions',
  'views',
  'bounceRate',
  'conversions',
  'score',
  'health',
  'warnings',
  'warningCount',
  'errorCount',
  'errors',
  'passed',
  'failed',
  'critical',
  'statusCode',
  'depth',
  'words',
  'wordCount',
  'inlinks',
  'outlinks',
  'internalLinks',
  'externalLinks',
  'backlinks',
  'domains',
  'referringDomains',
  'pages',
  'keywords',
  'issues',
  'indexable',
  'indexed',
  'canonical',
  'redirects',
  'crawled',
  'missing',
  'tracked',
  'change',
  'delta',
  'best',
  'worst',
  'average',
  'median',
  'share',
  'top3',
  'top10',
  'top100',
])
const labels = new Set(['state', 'status', 'severity', 'device', 'kind', 'source', 'metricsOrigin'])
const values = new Set([
  'ok',
  'open',
  'done',
  'failed',
  'running',
  'pending',
  'error',
  'warning',
  'critical',
  'info',
  'passed',
  'desktop',
  'mobile',
  'tablet',
  'purchased',
  'mixed',
  'import',
  'manual',
  'crawl',
  'google',
  'bing',
])
// Extra fields only for the corresponding site reads. All tool output is untrusted.
const details: Partial<Record<AgentArea, Set<string>>> = {
  competitors: new Set([
    'run',
    'number',
    'result',
    'sources',
    'coverage',
    'listed',
    'articles',
    'gaps',
    'planned',
    'read',
    'skipped',
    'ideas',
    'id',
    'kind',
    'confidence',
    'effort',
    'patterns',
    'feature',
    'strong',
    'weak',
    'value',
    'effect',
    'level',
    'chance',
    'topics',
    'pages',
    'covered',
    'rising',
    'falling',
    'basis',
    'standing',
    'course',
    'remaining',
    'section',
    'offset',
    'keywordTrend',
    'visits',
    'top10Terms',
    'delta',
    'previous',
    'newWinners',
    'count',
    'enabled',
    'missing',
  ]),
  backlinks: new Set([
    'domain',
    'links',
    'linkingDomains',
    'authority',
    'nofollow',
    'nofollowDomains',
    'follow',
    'broken',
    'brokenPages',
    'brokenLinks',
    'spam',
    'spamDomains',
    'newDomains',
    'lostDomains',
    'newLinks',
    'lostLinks',
    'new',
    'lost',
    'strongest',
    'recent',
    'before',
    'score',
    'first',
    'last',
    'seen',
    'from',
    'to',
    'anchor',
    'url',
    'target',
    'state',
    'imports',
    'sources',
    'search',
    'health',
    'anchors',
    'distinct',
    'top',
    'interval',
    'history',
    'inlinkRank',
    'domains',
    'rivals',
    'visits',
    'origins',
    'flag',
    'firstSeen',
    'importedAt',
    'measuredAt',
    'attributes',
    'types',
    'places',
    'name',
    'origin',
    'tlds',
    'countries',
    'platforms',
    'buckets',
    'unrated',
  ]),
  ai_visibility: new Set([
    'questions',
    'total',
    'answers',
    'mentioned',
    'mentionedPercent',
    'cited',
    'citedPercent',
    'assistants',
    'provider',
    'model',
    'origin',
    'shareOfVoice',
    'brands',
    'brand',
    'own',
    'domain',
    'sources',
    'course',
    'sharePercent',
    'changePoints',
    'promptId',
    'answerId',
    'question',
    'topic',
    'text',
    'excerpt',
    'latest',
    'measuredAt',
    'watched',
    'item',
    'percent',
    'base',
    'compared',
    'won',
    'lost',
    'rank',
    'before',
    'now',
    'sourceCount',
    'citationCount',
    'change',
    'comparison',
    'days',
    'citations',
    'assistant',
    'owner',
    'competitors',
    'domains',
    'key',
    'names',
    'name',
    'at',
    'url',
    'lastSeen',
    'earlierAnswerId',
  ]),
  local: new Set([
    'measurementId',
    'measuredAt',
    'location',
    'surface',
    'business',
    'phrase',
    'name',
    'figures',
    'measured',
    'found',
    'notFound',
    'planned',
    'top3',
    'top10',
    'hits',
    'percent',
    'interval',
    'point',
    'direction',
    'metres',
    'directions',
    'rating',
    'reviews',
    'businessId',
    'profile',
    'history',
    'votes',
    'photos',
    'category',
    'openDays',
    'own',
    'writtenAt',
    'answeredAt',
    'text',
    'answer',
    'stored',
    'unanswered',
    'low',
    'domain',
    'eligible',
    'radiusM',
    'devices',
    'change',
    'declared',
    'stars',
  ]),
  reports: new Set([
    'title',
    'state',
    'intro',
    'sections',
    'index',
    'chapter',
    'heading',
    'text',
    'withheld',
    'label',
    'value',
    'previous',
    'change',
    'table',
    'columns',
    'next',
  ]),
}

// Each word is tried once. A long one from outside must not stall the worker.
export const cleanChatText = (text: string) =>
  text
    .replace(/(?<![^\s@])[^\s@]+@[^\s@]+/gu, '[email]')
    .replace(
      /(?:[€$£]|\b(?:eur|usd|gbp))\s*\d[\d.,]*|(?<![\d.,])[.,]*\d[\d.,]*\s*(?:[€$£]|(?:eur(?:os?)?|usd|gbp|dollars?|cents?)\b)/giu,
      '[amount]',
    )

function project(value: unknown, area: AgentArea, depth = 0, field = ''): unknown {
  const extra = details[area]
  if (typeof value === 'string' && (extra?.has(field) || (area === 'reports' && field === 'rows')))
    return cleanChatText(value.replace(/(https?:\/\/[^\s?#]+)(?:[?#]\S*)?/giu, '$1')).slice(
      0,
      field === 'text' ? 600 : 160,
    )
  if (depth > 8 || !value || typeof value !== 'object') return undefined
  if (Array.isArray(value))
    return value.slice(0, 50).map((item) => project(item, area, depth + 1, field))
  if (area === 'reports' && 'withheld' in value && value.withheld === true) return { withheld: true }
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if ((metrics.has(key) || extra?.has(key)) && (typeof item === 'number' || typeof item === 'boolean'))
      result[key] = item
    else if (containers.has(key) || extra?.has(key)) result[key] = project(item, area, depth + 1, key)
    else if (
      typeof item === 'string' &&
      ((labels.has(key) && values.has(item)) ||
        (['date', 'day', 'from', 'to'].includes(key) && z.iso.date().safeParse(item).success) ||
        (['id', 'pageId', 'keywordId', 'auditId', 'runId'].includes(key) &&
          z.uuid().safeParse(item).success))
    )
      result[key] = item
  }
  return result
}

export type ToolAccess = {
  lease: chat.Lease
  path: { org: string; site: string }
  query: ChatChannel
  signal: AbortSignal
}
type Answer = { data?: unknown; part?: ChatPayload; reason?: ChatReason; finish?: string }
// Optional figures may be undefined. Only project() decides what leaves.
const frame = z.object({
  data: z.record(z.string(), z.unknown()),
  missing: z.array(z.object({ reason: z.string() })),
  page: z.object({ total: z.number().nullable() }).nullable(),
})
async function studyCard(ctx: ToolAccess, card: StudyCard): Promise<Answer> {
  const reply = await ctx.query(
    {
      chat: ctx.lease,
      capability: 'competitors.study_detail',
      input: { id: card.id, ...(card.idea && { idea: card.idea }) },
    },
    ctx.signal,
  )
  if (!reply.ok) return { reason: reply.error === 'not_shared' ? 'not_shared' : 'forbidden' }
  const found = frame.parse(reply.data)
  if (found.missing.some((item) => item.reason === 'not_shared')) return { reason: 'not_shared' }
  if (card.idea) {
    const result = z.object({ ideas: z.array(z.object({ id: z.string() })) }).parse(found.data.result)
    if (!result.ideas.some((idea) => idea.id === card.idea)) throw new Fault('invalid_request')
  }
  return { part: ChatPayload.parse({ kind: 'display', display: 'study', input: card }) }
}

async function lookup(ctx: ToolAccess, input: unknown, display: boolean): Promise<Answer> {
  const request = display ? show.parse(input) : read.parse(input)
  if (display && request.id === 'study') return studyCard(ctx, StudyCard.parse(request.input))
  const { id } = request
  const entry = capabilities.capabilities.find((item) => item.id === id)
  if (!entry || !readable('chat', areas, entry)) throw new Fault('forbidden')
  const args = entry.input.mcp.safeParse(request.input)
  if (!args.success || 'site' in request.input) throw new Fault('invalid_request')
  const reply = await ctx.query({ chat: ctx.lease, capability: id, input: request.input }, ctx.signal)
  if (!reply.ok && reply.error !== 'not_shared')
    return {
      reason: reply.error === 'unavailable' ? 'unavailable' : 'forbidden',
    }
  const result = reply.ok ? frame.parse(reply.data) : undefined
  const held = !result || result.missing.some((item) => item.reason === 'not_shared')
  if (display && (id === 'competitors.study_detail' || id === 'competitors.study_pages')) {
    if (held) return { reason: 'not_shared' }
    const card = StudyCard.parse({
      id: request.input.id,
      intent: id.endsWith('_pages') ? 'pages' : 'comparison',
    })
    return { part: ChatPayload.parse({ kind: 'display', display: 'study', input: card }) }
  }
  if (display)
    return {
      ...(held && { reason: 'not_shared' }),
      part: ChatPayload.parse({
        kind: 'display',
        display: displayOf(id),
        input: { id, input: request.input },
      }),
    }
  if (!result) return { reason: 'not_shared' }
  const data = {
    source: id,
    total: result.page?.total,
    data: project(result.data, entry.area),
  }
  return held ? { data, reason: 'not_shared' } : { data }
}

async function invoke(ctx: ToolAccess, name: string, input: unknown): Promise<Answer> {
  switch (name) {
    case 'query_data':
    case 'show':
      return lookup(ctx, input, name === 'show')
    case 'describe_query':
      return {
        data: ownForms(
          'chat',
          areas,
          z.strictObject({ ids: z.array(z.string()).max(3).default([]) }).parse(input),
        ),
      }
    case 'open_view': {
      const { view } = open.parse(input)
      return {
        part: {
          kind: 'display',
          display: 'open_view',
          input: { view, address: chatAddress(ctx.path, view) },
        },
      }
    }
    case 'propose_task':
      return { part: { kind: 'task', ...task.parse(input) } }
    case 'propose_purchase': {
      const proposed = offer.parse(input)
      selection[proposed.product].parse(proposed.selection)
      return { part: { kind: 'offer', ...proposed } }
    }
    case 'ask_back': {
      const { question } = ask.parse(input)
      return { part: { kind: 'text', text: question }, finish: question }
    }
    default:
      throw new Fault('forbidden')
  }
}

export async function chatTool(ctx: ToolAccess, call: ToolCall) {
  const started = performance.now()
  let input: z.infer<typeof ChatFields> = {}
  let answer: Answer
  try {
    input = ChatFields.parse(JSON.parse(call.arguments))
    answer = await invoke(ctx, call.name, input)
    if (answer.part) ChatPayload.parse(answer.part)
  } catch (error) {
    answer = {
      reason: error instanceof Fault && error.code === 'forbidden' ? 'forbidden' : 'invalid_response',
    }
  }
  const source = call.name.slice(0, 100) || 'unknown'
  const detail = {
    kind: 'call',
    capability: source,
    input,
    durationMs: Math.round(performance.now() - started),
    outcome: answer.reason ?? 'ok',
  }
  const record = ChatPayload.safeParse(detail).data ?? ChatPayload.parse({ ...detail, input: {} })
  const content = JSON.stringify({
    untrusted: true,
    source,
    outcome: detail.outcome,
    result: answer.data,
  })
  return { content, record, part: answer.part, finish: answer.finish }
}
