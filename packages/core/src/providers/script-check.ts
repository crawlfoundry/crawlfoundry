import { html, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse } from '../page-parser.ts'
import type { CheckResult } from '@crawlfoundry/contracts/sources'

export type ExpectedScript = {
  domain: string
  id: string
  url: string
  previousUrl?: string
  proof?: string
  linked?: boolean
}
// Only executable tags count. Inert markup, noscript HTML and foreign
// content cannot demonstrate installation. Never run third-party JS.
export function checkScript(markup: string, expected: ExpectedScript): CheckResult['status'] {
  const doc = parse(markup)
  const stack: Tree.Node[] = [doc]
  let count = 0,
    matched = false,
    verified = false
  while (stack.length) {
    const node = stack.pop()
    if (!node) break
    if ('tagName' in node) {
      if (node.namespaceURI !== html.NS.HTML || ['template', 'noscript'].includes(node.tagName)) continue
      if (node.tagName === 'script') {
        const attrs = new Map(node.attrs.map((a) => [a.name, a.value]))
        const kind = attrs.get('type')?.trim().toLowerCase() ?? ''
        if (
          !['', 'text/javascript', 'application/javascript', 'module'].includes(kind) ||
          attrs.has('nomodule') ||
          !attrs.get('src') ||
          !attrs.has('data-website-id')
        )
          continue
        count++
        if (
          (attrs.get('src') !== expected.url && attrs.get('src') !== expected.previousUrl) ||
          attrs.get('data-website-id') !== expected.id ||
          attrs.get('data-cf-host') !== expected.domain
        )
          continue
        matched = true
        verified =
          !!expected.proof &&
          attrs.get(
            expected.linked ? 'data-cf-audit-verification' : 'data-crawl-foundry-verification',
          ) === expected.proof
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child)
  }
  return count > 1 ? 'duplicate' : verified ? 'script' : matched ? 'installed' : 'missing'
}
