import type { SetupProgress } from '@crawlfoundry/contracts/session'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SignupRequests } from '@crawlfoundry/contracts/signup'
import { RequestError } from './api-response.ts'
import type { Label, Translate } from './messages.ts'
import { isSetupPage, setupPages, type SetupPage } from './setup-words.ts'

export type SetupMode = NonNullable<SetupProgress['mode']>
type Step = SetupProgress['done'][number]

// Every page of the way. The two of the visitor lie behind whoever reads this signed in.
export type WayPage = 'code' | 'account' | SetupPage
const parts = [
  { label: 'fsPartAccount', pages: ['code', 'account'] },
  { label: 'fsPartPlatform', pages: ['mode', 'modules', 'registration'] },
  { label: 'fsPartServices', pages: ['services', 'sources', 'providers', 'payments'] },
  { label: 'fsPartStart', pages: ['legal', 'website'] },
] as const satisfies { label: Label; pages: WayPage[] }[]

// Customers only pay where the installation is a platform of its own.
export const pagesOf = (mode: SetupProgress['mode']): SetupPage[] =>
  setupPages.filter((page) => page !== 'payments' || mode === 'platform')
export const nextPage = (page: SetupPage, mode: SetupProgress['mode']): SetupPage => {
  const pages = pagesOf(mode)
  return pages[pages.indexOf(page) + 1] ?? 'finish'
}
export const pageBefore = (page: SetupPage, mode: SetupProgress['mode']): SetupPage | undefined => {
  const pages = pagesOf(mode)
  return pages[pages.indexOf(page) - 1]
}
// Where the setup goes on.
export function openPage({ mode, last, done, skipped }: SetupProgress): SetupPage {
  const pages = pagesOf(mode)
  if (isSetupPage(last) && pages.includes(last)) return last
  return pages.find((page) => page === 'finish' || ![...done, ...skipped].includes(page)) ?? 'finish'
}
export const pagesLeft = (progress: SetupProgress) =>
  pagesOf(progress.mode).length - 1 - pagesOf(progress.mode).indexOf(openPage(progress))

export function wayOf(page: WayPage, mode: SetupProgress['mode']) {
  const shown = parts.map(({ label, pages }) => ({
    label,
    pages: pages.filter((entry) => entry !== 'payments' || mode === 'platform'),
  }))
  const all: WayPage[] = shown.flatMap(({ pages }) => pages)
  // The end lies behind every page.
  const at = page === 'finish' ? all.length : all.indexOf(page)
  return {
    at: at + 1,
    of: all.length,
    parts: shown.map(({ label, pages }) => ({
      label,
      pages: pages.map((entry) => {
        const own = all.indexOf(entry)
        return own < at ? ('done' as const) : own === at ? ('now' as const) : ('open' as const)
      }),
    })),
  }
}

export const wayParts = (t: Translate, way: ReturnType<typeof wayOf>) =>
  way.parts.map(({ label, pages }) => ({ label: t(label), pages }))

// A page counts as done or as skipped, never as both.
const marked = (progress: SetupProgress, step: Step, result: 'done' | 'skipped'): SetupProgress => {
  const without = (steps: Step[]) => steps.filter((entry) => entry !== step)
  const next = { ...progress, done: without(progress.done), skipped: without(progress.skipped) }
  return { ...next, [result]: [...next[result], step] }
}
// Whoever is signed in has the first pages behind them.
const entered = (progress: SetupProgress) =>
  (['language', 'code', 'account'] as const).reduce(
    (now, step) => (now.done.includes(step) ? now : marked(now, step, 'done')),
    progress,
  )
export const left = (page: SetupPage, result: 'done' | 'skipped') => (progress: SetupProgress) => ({
  ...marked(entered(progress), page, result),
  last: nextPage(page, progress.mode),
})
export const pausedAt = (page: SetupPage) => (progress: SetupProgress) => ({
  ...entered(progress),
  last: page,
})
export const chosen = (mode: SetupMode) => (progress: SetupProgress) => {
  if (progress.mode === mode) return progress
  // What was prepared for the former choice is prepared anew.
  const without = (steps: Step[]) =>
    steps.filter((step) => step !== 'modules' && step !== 'registration')
  return { ...progress, mode, done: without(progress.done), skipped: without(progress.skipped) }
}
// Changes the purpose afterwards and leaves everything else alone.
export const renamed = (mode: SetupMode) => (progress: SetupProgress) => ({ ...progress, mode })
export const ended = (progress: SetupProgress): SetupProgress => ({
  ...marked(entered(progress), 'finish', 'done'),
  last: 'finish',
  finished: true,
})

// Stores a step. Whoever set up something in another window meanwhile keeps it: the page reads
// the newest state and adds its own step to it.
export async function keepStep(
  now: SetupProgress,
  change: (progress: SetupProgress) => SetupProgress,
  api: {
    keep: (progress: SetupProgress) => Promise<SetupProgress>
    progress: () => Promise<SetupProgress>
  },
): Promise<SetupProgress> {
  for (let attempt = 1, from = now; ; attempt++) {
    const next = { ...change(from), version: from.version }
    if (JSON.stringify(next) === JSON.stringify(from)) return from
    try {
      return await api.keep(next)
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== 'conflict' || attempt === 3) throw error
      from = await api.progress()
    }
  }
}

// What fits the purpose, until somebody decides otherwise.
export const suited = {
  team: { registration: 'closed', without: ['reports'] },
  agency: { registration: 'closed', without: [] },
  platform: { registration: 'code', without: ['agents', 'knowledge'] },
} as const satisfies Record<
  SetupMode,
  { registration: SignupRequests['way']; without: readonly Feature[] }
>
export const suitedModules = (mode: SetupProgress['mode'], available: readonly Feature[]) => {
  const without: readonly Feature[] = suited[mode ?? 'agency'].without
  return available.filter((feature) => !without.includes(feature))
}
