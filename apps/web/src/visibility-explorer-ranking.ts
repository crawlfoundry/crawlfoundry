import type { ExplorationProviderResult } from '@crawlfoundry/contracts/visibility'

export function ranking(
  results: readonly Pick<ExplorationProviderResult, 'state' | 'brands' | 'citations'>[],
  field: 'brands' | 'citations',
) {
  const rows = new Map<string, { name: string; hits: Set<number> }>()
  results.forEach((result, index) => {
    if (result.state !== 'completed') return
    for (const value of result[field]) {
      const name = field === 'brands' ? value : new URL(value).hostname
      const key = name.toLowerCase()
      const row = rows.get(key) ?? { name, hits: new Set<number>() }
      row.hits.add(index)
      rows.set(key, row)
    }
  })
  return [...rows.values()].sort((a, b) => b.hits.size - a.hits.size)
}
