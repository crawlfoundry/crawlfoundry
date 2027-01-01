import { ContentGate } from '@crawlfoundry/contracts/agent/content'
import type { Instruction } from '@crawlfoundry/contracts/agents'
import { quoteAt } from '@crawlfoundry/contracts/content-signals'
import type { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import { knowledge, type Scope, type Tx } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { confirmed } from './content-check.ts'
import { factConflicts, type Fact } from './content-facts.ts'
import { changedParagraphs } from './content-paragraphs.ts'

type Source = { page: string; text: string; before?: string | undefined; path?: string }
type Known = Awaited<ReturnType<typeof confirmed>>

function findings(sources: Source[], known: Known) {
  const blocks: string[] = []
  const places: { page: string; paragraph: number }[] = []
  const unproven: ContentGate['unproven'] = []
  for (const source of sources) {
    const { page, text, before, path } = source
    for (const part of changedParagraphs(text, before, path)) {
      const { paragraph, linked, text: block } = part
      blocks.push(block)
      places.push({ page, paragraph })
      if (linked || unproven.length === 50) continue
      const at = block.search(/\p{N}/u)
      if (at >= 0) unproven.push({ page, paragraph, quote: quoteAt(block, at) })
    }
  }
  const used = new Set<Fact>()
  const conflicts = known
    ? factConflicts(blocks, known.facts, known.brand, used).map(({ paragraph, ...hit }) => ({
        ...places[paragraph - 1]!,
        ...hit,
      }))
    : []
  return { conflicts, unproven, used: [...used], empty: !blocks.length }
}

function outcome(
  { conflicts, unproven, empty }: ReturnType<typeof findings>,
  known: Known,
  disabled: boolean,
): Pick<ContentGate, 'state' | 'reason'> {
  if (empty) return { state: 'unchecked', reason: 'no_text' }
  if (!known) return { state: 'unchecked', reason: disabled ? 'disabled' : 'no_right' }
  if (conflicts.length) return { state: 'review', reason: 'conflict' }
  if (known.count === 0) return { state: 'unchecked', reason: 'no_facts' }
  if (known.facts.length !== known.count) return { state: 'unchecked', reason: 'partial' }
  if (unproven.length) return { state: 'clear', reason: 'unlinked' }
  return { state: 'clear', reason: null }
}

export async function contentGate(
  tx: Tx,
  s: Scope,
  pages: Instruction['pages'],
  files: RepositoryFiles = [],
  originals: RepositoryFiles = [],
) {
  const sources: Source[] = pages.flatMap(({ url, before, after }) =>
    after ? [{ page: url, text: after, before }] : [],
  )
  const ordered = files.toSorted((a, b) => a.path.localeCompare(b.path, 'en'))
  for (const { path, content } of ordered) {
    const before = originals.find((old) => old.path === path)?.content
    sources.push({ page: path, path, text: content, before })
  }
  const checksum = digest(JSON.stringify([pages, ordered]))
  const known = sources.length ? await confirmed(tx, s) : undefined
  const hits = findings(sources, known)
  const content = ContentGate.parse({
    ...outcome(hits, known, !known && !hits.empty && (await knowledge.disabled(tx, s))),
    checksum,
    conflicts: hits.conflicts.slice(0, 50),
    unproven: hits.unproven,
  })
  // The client receives no fingerprint of private knowledge.
  const seal = digest(JSON.stringify([checksum, !!known, hits.used, content.conflicts]))
  return { content, seal }
}

export function requireDecision(content: ContentGate, override?: true) {
  if (content.reason === 'conflict' && !override) throw new Fault('content_conflict')
  if (content.reason !== 'conflict' && override) throw new Fault('conflict')
}
