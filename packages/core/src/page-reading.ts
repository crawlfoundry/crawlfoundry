import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { PagePath, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { briefAddress } from './page-address.ts'
import { pageMarkdown, readableChars, skippedTags } from './page-markdown.ts'
import { children, parse, withinPageBudget } from './page-parser.ts'
import { pageKind } from './page-kind.ts'
import { commands, labText, passagesOf, visible } from './passages.ts'
import type { PageReason } from '@crawlfoundry/contracts/content-comparison'
import type { contentComparison } from '@crawlfoundry/database'

function hidden(node: Tree.Element) {
  return (
    skippedTags.has(node.tagName) ||
    node.attrs.some(
      ({ name, value }) =>
        name === 'hidden' ||
        name === 'inert' ||
        name === 'data-nosnippet' ||
        (name === 'role' && /^(?:navigation|menu|menubar|banner|contentinfo)$/i.test(value)) ||
        (name === 'aria-hidden' && value.toLowerCase() === 'true') ||
        (name === 'style' &&
          /(?:display\s*:\s*none|visibility\s*:\s*(?:collapse|hidden)|(?:opacity|font-size)\s*:\s*0(?:px|em|rem|%)?\s*(?:!|;|$))/i.test(
            value,
          )),
    )
  )
}

function reserved(node: Tree.Element) {
  if (node.tagName !== 'meta' && node.tagName !== 'link') return false
  const attr = (name: string) =>
    node.attrs
      .find((a) => a.name === name)
      ?.value.trim()
      .toLowerCase()
  const key = attr('name') ?? attr('http-equiv') ?? attr('rel') ?? ''
  const content = attr('content') ?? ''
  if (key === 'tdm-reservation') return content !== '0'
  if (/\btdm-policy\b/.test(key) || key === 'noai') return true
  if (key === 'content-signal') return /(?:ai-input|ai-train|search)\s*=\s*no/.test(content)
  return (
    /robots|crawlfoundry|googlebot|gptbot|ccbot/.test(key) &&
    /\b(?:none|noai|noindex|nosnippet|noarchive|noimageai|max-snippet:\s*0)\b/.test(content)
  )
}

export function labAddress(url: string) {
  if (!/^https:\/\/[^/@]+(?:\/|$)/i.test(url) || /[?#\\\s]/u.test(url)) return undefined
  return briefAddress(url)
}

export type PageReading =
  | { ok: false; reason: PageReason }
  | {
      ok: true
      text: string
      whole: boolean
      facts: NonNullable<contentComparison.WorkPage['facts']>
      passages: NonNullable<contentComparison.WorkPage['passages']>
    }

function inspect(html: string, url: string, key: string, language?: string): PageReading {
  const document = parse(html)
  const kind = URL.canParse(url) ? pageKind(document, url).kind : 'other'
  const stack: Tree.Node[] = [document]
  let whole = true
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node) {
      if (reserved(node)) return { ok: false, reason: 'opt_out' }
      if (
        node.childNodes.some(
          (child) => 'tagName' in child && child.attrs.some((a) => a.name === 'data-nosnippet'),
        )
      )
        whole = false
      if (node.tagName === 'html' && language) {
        const lang = node.attrs.find((a) => a.name === 'lang')?.value.trim()
        if (lang && lang.split('-')[0]!.toLowerCase() !== language.split('-')[0]!.toLowerCase())
          whole = false
      }
      // Keep link labels without synthesizing a link back to the base URL.
      if (node.tagName === 'a') node.tagName = 'span'
      if (node.tagName === 'summary') node.tagName = 'h3'
    }
    if ('childNodes' in node)
      node.childNodes = node.childNodes.filter((child) => !('tagName' in child && hidden(child)))
    children(node, stack)
  }
  const markdown = pageMarkdown(document, url)
  const cleaned = labText(markdown.text)
  const text = cleaned.slice(0, readableChars).toWellFormed()
  const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1]!.slice(0, 160).toWellFormed())
  const facts = {
    title: labText(markdown.title).slice(0, 500).toWellFormed() || null,
    headings: headings.slice(0, 100),
    kind,
  }
  const all = passagesOf({ key, version: '1', text })
  if (!all.length) return { ok: false, reason: 'empty' }
  const passages: NonNullable<contentComparison.WorkPage['passages']> = []
  let bytes = 0
  for (const part of all) {
    bytes += Buffer.byteLength(JSON.stringify(part)) + 32
    if (bytes > 1_000_000 || passages.length === 6000) break
    passages.push(part)
  }
  if (!passages.length) return { ok: false, reason: 'too_large' }
  whole &&=
    markdown.text.length < readableChars &&
    cleaned.length <= readableChars &&
    all.length === passages.length &&
    headings.length <= 100 &&
    all.at(-1)!.to === text.length &&
    visible(markdown.text).replace(/\s+/gu, ' ').trim() === text.replace(/\s+/gu, ' ') &&
    !commands(markdown.text.replace(/\s+/g, ' '))
  return { ok: true, text, whole, facts, passages }
}

export function readPageText(html: string, url: string, key = 'page', language?: string): PageReading {
  return withinPageBudget(() => inspect(html, url, key, language)) ?? { ok: false, reason: 'too_large' }
}

export function labPageText(html: string, url: string) {
  const result = readPageText(html, url)
  return result.ok ? result.text : result.reason === 'empty' ? '' : null
}

export type PageRequest = {
  url: string
  key?: string
  language?: string
  run: string
  organizationId: string
  workspaceId: string
  approvalId: string
  fetch: FetchPage
  signal: AbortSignal
  permit: () => Promise<boolean>
}

export async function readPage(input: PageRequest): Promise<PageReading> {
  const { url, run, approvalId, signal, permit } = input
  const target = labAddress(url)
  if (!target || signal.aborted || !(await permit())) return { ok: false, reason: 'blocked' }
  const result = await input.fetch(
    {
      ...target,
      run,
      binding: {
        kind: 'public',
        approvalId,
        organizationId: OrganizationId.parse(input.organizationId),
        workspaceId: WorkspaceId.parse(input.workspaceId),
      },
    },
    signal,
    permit,
  )
  if (signal.aborted || !(await permit())) return { ok: false, reason: 'blocked' }
  if (!result.ok) {
    const reasons = {
      denied: 'blocked',
      dns: 'blocked',
      redirect: 'blocked',
      robots: 'robots',
      oversize: 'too_large',
      unsupported: 'not_html',
      busy: 'timeout',
      interrupted: 'timeout',
      throttled: 'status',
      unreachable: 'status',
    } as const
    return { ok: false, reason: reasons[result.reason] }
  }
  if (result.status !== 200 || !PagePath.safeParse(result.path).success)
    return { ok: false, reason: 'status' }
  if (result.robots?.noindex || result.robots?.googlebot?.noindex || result.robots?.bingbot?.noindex)
    return { ok: false, reason: 'opt_out' }
  return readPageText(result.html, url, input.key, input.language)
}
