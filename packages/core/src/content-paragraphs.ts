import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { textBlocks, textLink } from '@crawlfoundry/contracts/content-signals'

const separate = /^(?:p|div|li|h[1-6]|section|article|header|footer|title|td|tr|blockquote|br|hr)$/
const skip = /^(?:script|style|code|pre|template|svg|noscript)$/

function visible(text: string) {
  const parts: string[] = []
  const attributes: string[] = []
  const pending: (DefaultTreeAdapterMap['childNode'] | string)[] =
    parseFragment(text).childNodes.reverse()
  while (pending.length) {
    const node = pending.pop()!
    if (typeof node === 'string') parts.push(node)
    else if ('value' in node) parts.push(node.value)
    else if ('tagName' in node && !skip.test(node.tagName)) {
      const { tagName, attrs } = node
      const attr = (name: string) => attrs.find((a) => a.name === name)?.value
      const description = tagName === 'meta' && attr('name')?.toLowerCase() === 'description'
      for (const value of [attr('title'), attr('alt'), description && attr('content')])
        if (value) attributes.push(value.replace(/\s+/gu, ' '))
      if (separate.test(tagName)) {
        parts.push('\n\n')
        pending.push('\n\n')
      }
      const href = tagName === 'a' && attr('href')
      if (href && /^(?:https?:\/\/|\/)/i.test(href)) {
        parts.push('[')
        pending.push('](/source)')
      }
      pending.push(...node.childNodes.reverse())
    }
  }
  return [...textBlocks(parts.join('')), ...attributes]
}

// Content JSON stores the copy in string values. Ignore keys, counters and flags.
function strings(text: string) {
  const values: string[] = []
  const pending: unknown[] = [JSON.parse(text)]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') values.push(value)
    else if (value && typeof value === 'object')
      pending.push(...Object.values(value as Record<string, unknown>).reverse())
  }
  return values.join('\n\n')
}

function proseLines(text: string) {
  let fence = ''
  return text
    .split(/\r?\n/)
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
        return ''
      }
      if (marker) {
        fence = marker
        return ''
      }
      return line.replace(/`[^`]*`/g, '').replace(/^[ \t]*#{1,6}[ \t]+/, '')
    })
    .join('\n')
}

function paragraphs(input: string, path?: string) {
  if (!input || (path && !/\.(?:html?|mdx?|txt|json|vue|svelte|astro)$/.test(path))) return []
  const text = path?.endsWith('.json') ? strings(input) : input
  const prose =
    path && /\.(?:html?|vue|svelte)$/.test(path)
      ? text
      : proseLines(text.replace(/^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/, ''))
  return visible(prose).map((part) => ({
    linked: !!part.match(textLink),
    text: part
      .replace(/!?\[([^\]\n]{0,300})\]\([^\s)]{1,1000}\)/gu, '$1')
      .replace(/\s+/gu, ' ')
      .trim(),
  }))
}

export function changedParagraphs(after: string, before = '', path?: string) {
  const old = new Map<string, number>()
  const key = (part: { linked: boolean; text: string }) => Number(part.linked) + part.text
  for (const part of paragraphs(before, path)) old.set(key(part), (old.get(key(part)) ?? 0) + 1)
  return paragraphs(after, path).flatMap((part, i) => {
    const count = old.get(key(part)) ?? 0
    if (count) old.set(key(part), count - 1)
    return count || !part.text ? [] : [{ ...part, paragraph: i + 1 }]
  })
}
