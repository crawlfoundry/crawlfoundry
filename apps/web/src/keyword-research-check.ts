import { completeStatistics, normalize, pageSize } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import type { Page } from './context.ts'
import type { Region } from './keyword-research-opportunities.ts'

export async function checkTerms(
  { site, client }: Pick<Page, 'site' | 'client'>,
  { market, language, device }: Region,
  phrases: string[],
  signal: AbortSignal,
) {
  if (!phrases.length || phrases.length > pageSize) throw new RequestError('too_large')
  async function lookup(target: Region['device']) {
    signal.throwIfAborted()
    const result = await client.lookupKeywords(
      { market, language, device: target, location: null, engine: 'google', phrases },
      signal,
    )
    if (result.workspaceId !== site.workspaceId || result.ids.length !== phrases.length)
      throw new RequestError('forbidden')
    return result.ids
  }
  const exact = await lookup(device)
  const other = device === 'desktop' ? 'mobile' : 'desktop'
  const siblings = exact.includes(null) ? await lookup(other) : []
  return Promise.all(
    phrases.map(async (phrase, index) => {
      const id = exact[index] ?? siblings[index]
      if (!id) return { phrase, detail: null, shared: null }
      signal.throwIfAborted()
      const detail = await client.keyword(id, signal)
      const { workspaceId, entry } = detail
      if (
        workspaceId !== site.workspaceId ||
        entry.id !== id ||
        normalize(entry.phrase) !== normalize(phrase) ||
        entry.market !== market ||
        entry.language !== language ||
        entry.device !== (exact[index] ? device : other) ||
        entry.location !== null
      )
        throw new RequestError('conflict')
      if (exact[index]) return { phrase, detail, shared: null }
      // Only a supplier overview applies to both devices. Never select,
      // open, order or track the sibling in place of the requested term.
      const shared = detail.metricsHistory.find(
        (reading) => reading.source === 'provider' && completeStatistics(reading.value),
      )
      return { phrase, detail: null, shared: shared ?? null }
    }),
  )
}
