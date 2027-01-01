import { MIMEType } from 'node:util'
import { attr, elements, inHead } from './audit-document.ts'
import { parse, withinPageBudget } from './page-parser.ts'

// Read actual meta elements, never text inside comments, scripts or unrelated attributes.
export function htmlCharset(head: string) {
  const nodes = withinPageBudget(() => elements(parse(head)))
  for (const node of nodes ?? []) {
    if (node.tagName !== 'meta' || !inHead(node)) continue
    const label = attr(node, 'charset')
    if (label) return label
    if (attr(node, 'http-equiv')?.toLowerCase() !== 'content-type') continue
    try {
      const type = new MIMEType(attr(node, 'content') ?? '')
      const charset = type.params.get('charset')
      if (type.essence === 'text/html' && charset) return charset
    } catch {
      continue
    }
  }
  return undefined
}
