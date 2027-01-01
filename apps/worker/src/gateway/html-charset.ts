import { MIMEType } from 'node:util'
import { defaultTreeAdapter, html, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'

// The fetch service holds no application code, so it reads the short start of a page itself.
// Nested formatting can multiply elements. A page that does so names no character set.
const elementLimit = 20_000
class TooManyElements extends Error {}

function metaElements(head: string) {
  let left = elementLimit
  const found: Tree.Element[] = []
  parse(head, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(name, namespace, attributes) {
        if (--left < 0) throw new TooManyElements()
        const node = defaultTreeAdapter.createElement(name, namespace, attributes)
        if (name === 'meta' && namespace === html.NS.HTML) found.push(node)
        return node
      },
    },
  })
  return found.filter(
    ({ parentNode: parent }) => parent && 'tagName' in parent && parent.tagName === 'head',
  )
}

// Read actual meta elements, never text inside comments, scripts or unrelated attributes.
export function htmlCharset(head: string) {
  let nodes: Tree.Element[]
  try {
    nodes = metaElements(head)
  } catch (error) {
    if (!(error instanceof TooManyElements)) throw error
    return undefined
  }
  for (const node of nodes) {
    const attr = (key: string) => node.attrs.find((a) => a.name === key)?.value.trim()
    const label = attr('charset')
    if (label) return label
    if (attr('http-equiv')?.toLowerCase() !== 'content-type') continue
    try {
      const type = new MIMEType(attr('content') ?? '')
      const charset = type.params.get('charset')
      if (type.essence === 'text/html' && charset) return charset
    } catch {
      continue
    }
  }
  return undefined
}
