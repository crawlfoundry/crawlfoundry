import { pageHtmlBytes } from '@crawlfoundry/contracts/fetch'
import {
  defaultTreeAdapter as tree,
  Parser,
  Tokenizer,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes as Tree,
  type TreeAdapter,
} from 'parse5'

export class PageBudgetExceeded extends Error {}
export const parserNodeLimit = 400_000

export function withinPageBudget<T>(read: () => T): T | null {
  try {
    return read()
  } catch (error) {
    if (!(error instanceof PageBudgetExceeded)) throw error
    return null
  }
}

function exceeded(): never {
  throw new PageBudgetExceeded('Page exceeds the analysis budget')
}

const depthLimit = 2000
const cpuBudget = 2_000_000 // Microseconds of parser work per page.
function cpu() {
  const { user, system } = process.threadCpuUsage()
  return user + system
}

// Check work still buffered by parse5 before it reaches the tree.
class PageTokenizer extends Tokenizer {
  private remaining = 8192
  private substitutions = 0
  private readonly parser: Parser<DefaultTreeAdapterMap>
  private readonly until: number

  constructor(parser: Parser<DefaultTreeAdapterMap>, until: number) {
    super(parser.options, parser)
    this.parser = parser
    this.until = until
  }

  protected override _consume() {
    if (--this.remaining === 0) {
      this.remaining = 8192
      const token = this.currentToken
      if (
        this.parser.pendingCharacterTokens.length > 32_768 ||
        this.currentAttr.name.length > 8192 ||
        (token && 'tagName' in token && token.tagName.length > 8192) ||
        (token &&
          'publicId' in token &&
          (token.name?.length ?? 0) + (token.publicId?.length ?? 0) + (token.systemId?.length ?? 0) >
            8192) ||
        cpu() > this.until
      )
        exceeded()
    }
    return super._consume()
  }

  protected override _flushRun(text: string) {
    if (text && ++this.substitutions > 1_000_000) exceeded()
    super._flushRun(text)
  }

  protected override _createAttr(first: string) {
    const tag = this.currentToken
    if (tag && 'attrs' in tag && tag.attrs.length >= 2048) exceeded()
    super._createAttr(first)
  }
}

type Budget = {
  pending?: Tree.TextNode
  parts: string[]
  nodes: number
  attributeChars: number
  attributes: number
  depth: number
  moves: number
  runs: number
  insertions: number
  until: number
}

// Join short runs in batches so ordinary prose needs no per-word storage.
function flushText(page: Budget) {
  if (page.pending && page.parts.length) {
    page.pending.value += page.parts.join('')
    page.parts.length = 0
  }
}

function checkTime(page: Budget) {
  const now = cpu()
  if (!page.until) page.until = now + cpuBudget
  else if (now > page.until) exceeded()
}

function count(page: Budget) {
  if (--page.nodes < 0) exceeded()
  if (page.nodes % 1024 === 0) checkTime(page)
}

function charge(page: Budget, attrs: Tree.Element['attrs']) {
  page.attributes += attrs.length
  for (const attr of attrs) page.attributeChars += attr.name.length + attr.value.length
  if (page.attributes > 400_000 || page.attributeChars > pageHtmlBytes) exceeded()
}

// Most elements have only one or two children. Keep those arrays compact.
const appendChild: typeof tree.appendChild = (parent, child) => {
  const first = parent.childNodes[0]
  if (!first) parent.childNodes = [child]
  else if (parent.childNodes.length === 1) parent.childNodes = [first, child]
  else return tree.appendChild(parent, child)
  child.parentNode = parent
}

const adapter: TreeAdapter<DefaultTreeAdapterMap> & ThisType<Budget> = {
  ...tree,
  appendChild,
  onItemPush() {
    if (++this.depth > depthLimit) exceeded()
  },
  onItemPop() {
    this.depth--
  },
  createElement(name, namespace, attrs) {
    count(this)
    if (attrs.length) charge(this, attrs)
    return tree.createElement(name, namespace, attrs.length === 1 ? [attrs[0]!] : attrs)
  },
  adoptAttributes(element, attrs) {
    charge(this, attrs)
    tree.adoptAttributes(element, attrs)
  },
  createDocumentFragment() {
    count(this)
    return tree.createDocumentFragment()
  },
  setDocumentType(document, name, publicId, systemId) {
    count(this)
    tree.setDocumentType(document, name, publicId, systemId)
  },
  createCommentNode(data) {
    count(this)
    return tree.createCommentNode(data)
  },
  // Adjacent text can share a node.
  insertText(parent, text) {
    if (++this.runs > pageHtmlBytes) exceeded()
    const last = parent.childNodes[parent.childNodes.length - 1]
    if (last && tree.isTextNode(last)) {
      if (last !== this.pending) {
        flushText(this)
        this.pending = last
      }
      this.parts.push(text)
      if (this.parts.length === 1024) flushText(this)
    } else {
      count(this)
      appendChild(parent, tree.createTextNode(text))
    }
  },
  insertTextBefore(parent, text, reference) {
    flushText(this)
    if (++this.insertions > 1_500_000) exceeded()
    if (this.insertions % 1024 === 0) checkTime(this)
    const before = parent.childNodes.length
    tree.insertTextBefore(parent, text, reference)
    if (parent.childNodes.length !== before) count(this)
  },
  detachNode(node) {
    if (++this.moves > parserNodeLimit) exceeded()
    if (this.moves % 1024 === 0) checkTime(this)
    tree.detachNode(node)
  },
}

// Moving existing children can change their final depth.
function checkDepth(node: Tree.Node, depth: number) {
  if (!('childNodes' in node)) return
  if (depth > depthLimit) exceeded()
  for (const child of node.childNodes) checkDepth(child, depth + 1)
}

export type PageSource = string | Tree.Document

export function parse(html: PageSource): Tree.Document {
  if (typeof html !== 'string') return html
  const treeAdapter = Object.create(adapter) as typeof adapter & Budget
  treeAdapter.nodes = Math.min(parserNodeLimit, Math.max(50_000, html.length + 4096)) - 1
  treeAdapter.depth = 0
  treeAdapter.parts = []
  treeAdapter.runs = 0
  treeAdapter.insertions = 0
  treeAdapter.attributes = 0
  treeAdapter.attributeChars = 0
  treeAdapter.moves = 0
  treeAdapter.until = 0
  const parser = new Parser<DefaultTreeAdapterMap>({ treeAdapter })
  // Short input fits in all tokenizer buffers.
  if (html.length > 4096) {
    checkTime(treeAdapter)
    parser.tokenizer = new PageTokenizer(parser, treeAdapter.until)
  }
  parser.tokenizer.write(html, true)
  flushText(treeAdapter)
  if (treeAdapter.moves) checkDepth(parser.document, 0)
  return parser.document
}

export function children(node: Tree.Node, stack: Pick<Tree.Node[], 'push'>) {
  if ('childNodes' in node)
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]
      if (child) stack.push(child)
    }
}

// Read inner labels first. Every copy, including text from a nested label,
// spends part of the same page allowance.
export function pageLabels(
  kind: 'audit' | 'monitor',
  source?: PageSource | number,
): { collect: (node: Tree.Element) => string; labels: Map<Tree.Element, string> } {
  let remaining =
    typeof source === 'number' ? source : 2_000_000 + (typeof source === 'string' ? source.length : 0)
  const labels = new Map<Tree.Element, string>()
  const monitor = kind === 'monitor'
  function collect(node: Tree.Element) {
    if (!remaining) return ''
    const heading = node.tagName === 'h1'
    const limit = Math.min(remaining, heading ? 20_000 : monitor ? 300 : 500)
    const stack: Tree.Node[] = [node]
    let text = ''
    let leading = false
    let gap = false
    let used = 0
    function append(value: string) {
      if (heading) {
        text += value.slice(0, limit - text.length)
        return
      }
      // The audit includes the last text run that starts before its cutoff.
      if (!monitor) {
        if (!used && /^\s/.test(value)) leading = true
        value = (used ? value : value.trimStart()).slice(0, 500)
        used += value.length
      }
      let end = 0
      for (const part of value.matchAll(/\S+/g)) {
        if (gap || part.index > end) {
          if (text) text += ' '
          else leading = true
        }
        gap = false
        text += part[0].slice(0, limit - text.length)
        if (text.length === limit) return
        end = part.index + part[0].length
      }
      gap ||= end < value.length
    }
    while (stack.length && text.length < limit && used < 500) {
      const child = stack.pop()!
      if ('value' in child) append(child.value)
      else if ('tagName' in child) {
        const label = child.tagName === node.tagName ? labels.get(child) : undefined
        if (label !== undefined) append(label)
        else if (child.tagName === 'img') {
          const alt = child.attrs.find((attr) => attr.name === 'alt')?.value ?? ''
          if (monitor) gap = true
          append(monitor ? alt : alt.trim())
          if (monitor) gap = true
        } else if (monitor || !['script', 'style', 'template', 'noscript'].includes(child.tagName))
          children(child, stack)
      }
    }
    remaining -= text.length
    // Keep word boundaries for a parent without adding them to the link itself.
    labels.set(node, (leading ? ' ' : '') + text + (gap ? ' ' : ''))
    return monitor ? text : text.trim()
  }
  return { collect, labels }
}
