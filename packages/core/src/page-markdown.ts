import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'

// The readable part of a page as Markdown: headings, paragraphs, lists, tables and links.
// Navigation, forms and scripts stay out. What it returns is foreign text, never an instruction.

export const readableChars = 150_000
export const skippedTags = new Set(
  'script style noscript template svg nav footer form iframe canvas select button dialog'.split(' '),
)
const blocks = new Set(
  'address article aside blockquote body dd div dl dt fieldset figcaption figure header hr main ol p pre section table tbody thead tfoot ul'.split(
    ' ',
  ),
)
const attribute = (node: Tree.Element, name: string) =>
  node.attrs.find((attr) => attr.name === name)?.value
const oneLine = (value: string) =>
  value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').replace(/[\p{Cf}\p{Cs}]/gu, '')

function find(root: Tree.Node, tag: string): Tree.Element | undefined {
  const stack: Tree.Node[] = [root]
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node && node.tagName === tag) return node
    if ('childNodes' in node) stack.push(...node.childNodes.toReversed())
  }
  return undefined
}

export function pageMarkdown(html: string, base: string) {
  const document = parse(html)
  const title = find(document, 'title')
    ?.childNodes.map((child) => ('value' in child ? child.value : ''))
    .join(' ')
  const metas: Tree.Element[] = []
  let out = ''
  // Break to a new block before the next word, or to a new line in a list.
  let gap = ''
  const add = (text: string) => {
    if (!text.trim()) {
      if (text && out && !gap) gap = ' '
      return
    }
    const lead = /^\s/.test(text) && !gap ? ' ' : gap
    out += (out ? lead : '') + text.trim()
    gap = /\s$/.test(text) ? ' ' : ''
  }
  const open = (kind: '\n' | '\n\n') => {
    if (gap !== '\n\n') gap = kind
  }
  // An explicit stack, because a hostile page can be nested deeper than the call stack.
  const stack: (Tree.Node | (() => void))[] = [find(document, 'main') ?? document]
  while (stack.length && out.length < readableChars) {
    const node = stack.pop()!
    if (typeof node === 'function') {
      node()
      continue
    }
    if ('value' in node) {
      add(oneLine(node.value))
      continue
    }
    if (!('childNodes' in node)) continue
    const after: (() => void)[] = []
    if ('tagName' in node) {
      const tag = node.tagName
      if (tag === 'title' || tag === 'head' || skippedTags.has(tag)) continue
      const heading = /^h([1-6])$/.exec(tag)
      if (heading || blocks.has(tag)) {
        open('\n\n')
        after.push(() => open('\n\n'))
      }
      if (heading) add('#'.repeat(Number(heading[1])) + ' ')
      if (tag === 'br' || tag === 'tr') open('\n')
      if (tag === 'li') {
        open('\n')
        add('- ')
      }
      if (tag === 'td' || tag === 'th') after.push(() => add(' | '))
      if (tag === 'a') {
        const target = URL.parse(attribute(node, 'href') ?? '', base)
        const from = out.length
        after.push(() => {
          const words = out.slice(from)
          if (target && /^https?:$/.test(target.protocol) && !/[\n[\]]/.test(words) && words.trim())
            out =
              out.slice(0, from) +
              words.replace(
                /^(\s*)(.*)$/u,
                (_, space: string, label: string) =>
                  `${space}[${label}](${target.origin + target.pathname})`,
              )
        })
      }
    }
    stack.push(...after.toReversed(), ...node.childNodes.toReversed())
  }
  const head = find(document, 'head')
  for (const node of head?.childNodes ?? [])
    if ('tagName' in node && node.tagName === 'meta') metas.push(node)
  const description = metas.find((node) => attribute(node, 'name')?.toLowerCase() === 'description')
  // A cut can halve an emoji, and the database takes whole characters only.
  const clean = (value: string | undefined, max: number) =>
    oneLine(value ?? '')
      .trim()
      .slice(0, max)
      .toWellFormed()
  return {
    title: clean(title, 300),
    description: clean(description && attribute(description, 'content'), 600),
    text: out.slice(0, readableChars).toWellFormed(),
  }
}
