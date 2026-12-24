import {
  marketTarget,
  readTarget,
  targetText,
  type MarketTarget,
  type ReadTarget,
  type TargetScope,
} from '@crawlfoundry/contracts/market-target'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { Search } from './context.ts'
import { readDomainInput } from './domain-input.ts'

// The part of the domain an address names. A folder or page without its path, or a
// path no list can hold, means the whole domain.
export function searchTarget({ tgScope, tgPath }: Search): MarketTarget | undefined {
  if (!tgScope || (tgScope !== 'host' && !tgPath)) return undefined
  return marketTarget(tgScope, tgPath)
}
// The whole domain writes no key, so older bookmarks stay the same.
export const targetSearch = (target: MarketTarget | undefined): Pick<Search, 'tgScope' | 'tgPath'> => ({
  tgScope: target?.scope,
  tgPath: target?.path || undefined,
})

export type FieldScope = TargetScope | 'domain'
export type TargetEntry = { text: string; scope?: FieldScope | undefined }
// What the field of a domain, folder or page means. Undefined while it names no website.
export function readEntry({ text, scope }: TargetEntry): ReadTarget | undefined {
  const input = readDomainInput(text)
  if (input.kind === 'help') return undefined
  if (input.kind === 'domain') {
    // Whatever stands before the name, such as a mistyped https, does not count.
    const at = Math.max(0, text.toLowerCase().indexOf(input.domain))
    const read = readTarget(text.slice(at), scope)
    if (read) return read
  }
  return {
    domain: marketDomain(input.domain),
    path: '/',
    scope: 'domain',
    dropped: false,
    refused: false,
  }
}
// What the field means after it opened with a part. It shows a readable path, which can
// lose how the address writes it. An unchanged text therefore keeps the known path.
export function readAgain(entry: TargetEntry, domain: string, part: MarketTarget | undefined) {
  const read = readEntry(entry)
  const { scope, text } = entry
  if (!read || !part || !scope || scope === 'domain' || text !== targetText(domain, part)) return read
  const target = scope === part.scope ? part : marketTarget(scope, part.path)
  return target ? { ...read, path: target.path || '/', target, refused: false } : read
}
