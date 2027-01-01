import { randomUUID } from 'node:crypto'
import type { Route } from 'playwright'
import {
  answersPerRunLimit,
  promptLimit,
  VisibilityState,
  type Exploration,
  type ExplorationProviderResult,
  type LiveVisibilityProvider,
  type VisibilityOffer,
} from '@crawlfoundry/contracts/visibility'

const profile = 'a'.repeat(64)
const priceVersion = 1
const base = {
  profile,
  priceVersion,
  webSearch: true,
  paid: true,
  estimatedUsd: null,
  maximumUsd: null,
  eurPerUsd: null,
  unitFeeUsd: null,
  outputTokens: 1024,
}
export const longName = 'meta-llama/llama-4-maverick-17b-128e-instruct-preview'
export const shortName = 'llama-4-maverick-17b…'
// The models of three kinds of installation: linked with Crawl Foundry, own keys, the cloud.
export const linkedModel: VisibilityOffer = {
  ...base,
  provider: 'openai',
  label: 'ChatGPT',
  model: 'gpt-6-luna',
  maximumCents: 0,
  externalMaximumCents: 4,
  payer: 'operator',
  via: 'connect',
}
export const keyModel: VisibilityOffer = {
  ...base,
  provider: 'openrouter',
  label: 'OpenRouter',
  model: longName,
  webSearch: false,
  // Who pays the provider directly also sees its currency.
  estimatedUsd: '0.02',
  maximumUsd: '0.12',
  eurPerUsd: '1',
  maximumCents: 0,
  externalMaximumCents: 12,
  payer: 'operator',
}
export const cloudModel: VisibilityOffer = {
  ...base,
  provider: 'anthropic',
  label: 'Claude',
  model: 'claude-haiku-5-5',
  maximumCents: 7,
  via: 'openrouter',
}
export const serverModel: VisibilityOffer = {
  ...base,
  provider: 'local',
  label: 'Local model',
  model: 'qwen3-next-80b-a3b-instruct-q4_k_m',
  webSearch: false,
  paid: false,
  maximumCents: 0,
  priceVersion: null,
}

const answer = (
  offer: VisibilityOffer,
  named: string[],
  failed: boolean,
): ExplorationProviderResult => ({
  provider: offer.provider as LiveVisibilityProvider,
  label: offer.label,
  model: offer.model,
  state: failed ? 'failed' : 'completed',
  response: failed ? null : named.join(' und ') + ' sind einen Blick wert.',
  citations: [],
  sources: failed ? [] : ['https://ratgeber.example/' + offer.provider],
  followUps: [],
  brands: failed ? [] : named,
  mentioned: named.includes('Garten') && !failed,
  cited: false,
  maximumCents: offer.maximumCents,
  chargedCents: failed ? 0 : offer.maximumCents,
  actualUsd: null,
  ...(offer.via === 'connect' && { via: 'connect' as const }),
})

// Answers the explorer of one website. Everything it is asked is kept in order.
export function ownModels(workspaceId: string, release: string) {
  const asked: string[] = []
  const state = {
    offers: [] as VisibilityOffer[],
    canBuy: true,
    affordable: true,
    availableCents: 1000,
    limitRemainingCents: null as number | null,
    fails: [] as string[],
    issue: undefined as VisibilityState['issue'],
    refuse: false,
    // How often the page asked what is known.
    polls: 0,
    rows: [] as Exploration[],
    hold: () => Promise.resolve(),
  }
  const reply = (more: Partial<VisibilityState>) =>
    VisibilityState.parse({
      workspaceId,
      prompt: null,
      version: 1,
      canManage: state.canBuy,
      canBuy: state.canBuy,
      offer: null,
      offers: state.offers,
      wallet: { availableCents: state.availableCents, priceVersion, limitRemainingCents: null },
      quotas: {
        trackedPromptsUsed: 0,
        trackedPromptsLimit: promptLimit,
        answersPerRunLimit,
      },
      plan: null,
      plans: [],
      runs: [],
      ...more,
    })
  async function handle(route: Route) {
    const body = route.request().postDataJSON() as {
      action: string
      explorationId?: string
      text: string
      brand: string
      market: Exploration['market']
      language: Exploration['language']
      providers: string[]
      maximumCents: number
      approval?: { externalMaximumCents: number }
    }
    if (!body.action.startsWith('explorer-')) return route.fallback()
    if (body.action === 'explorer-status') state.polls++
    if (state.refuse && body.action === 'explorer-status') return route.abort()
    const { text, brand, market, language } = body
    const lines = state.offers.filter(({ provider }) => body.providers?.includes(provider))
    const total = lines.reduce((sum, line) => sum + line.maximumCents, 0)
    const direct = lines.reduce((sum, line) => sum + (line.externalMaximumCents ?? 0), 0)
    if (body.action === 'explorer-quote') {
      asked.push('quote ' + body.providers.join(' '))
      return route.fulfill({
        headers: { 'X-Crawl-Release': release },
        json: reply({
          explorationQuote: {
            approval: {
              request: randomUUID(),
              expiresAt: Date.now() + 600_000,
              externalMaximumCents: direct,
              signature: profile,
            },
            quantity: 1,
            lines,
            totalMaximumCents: total,
            totalEstimatedUsd: null,
            totalMaximumUsd: null,
            eurPerUsd: null,
            priceVersion,
            availableCents: state.availableCents,
            limitRemainingCents: state.limitRemainingCents,
            affordable: state.affordable,
            ...{ text, brand, market, language },
          },
        }),
      })
    }
    if (body.action === 'explorer-run') {
      asked.push(
        'run ' +
          body.providers.join(' ') +
          ' ' +
          String(body.maximumCents + (body.approval?.externalMaximumCents ?? 0)),
      )
      await state.hold()
      if (state.issue)
        return route.fulfill({
          headers: { 'X-Crawl-Release': release },
          json: reply({ issue: state.issue }),
        })
      const results = lines.map((line, i) =>
        answer(
          line,
          i ? ['Holzfeld'] : ['Garten', 'Holzfeld', 'Tak'],
          state.fails.includes(line.provider),
        ),
      )
      const failed = results.filter((row) => row.state !== 'completed').length
      const row: Exploration = {
        id: randomUUID() as Exploration['id'],
        workspaceId: workspaceId as Exploration['workspaceId'],
        ...{ text, brand, market, language },
        state: !failed ? 'completed' : failed === results.length ? 'failed' : 'partial',
        maximumCents: total,
        chargedCents: total,
        actualUsd: null,
        eurPerUsd: null,
        priceVersion,
        createdAt: Date.now(),
        finishedAt: Date.now(),
        savedPromptId: null,
        results,
      }
      state.rows.unshift(row)
      return route.fulfill({
        headers: { 'X-Crawl-Release': release },
        json: reply({ exploration: row }),
      })
    }
    return route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: reply({
        explorations: state.rows.slice(0, 20),
        explorationTotal: state.rows.length,
        ...(body.explorationId && {
          exploration: state.rows.find((row) => row.id === body.explorationId) ?? null,
        }),
      }),
    })
  }
  return { asked, state, handle }
}
