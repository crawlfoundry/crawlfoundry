import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse, PageBudgetExceeded, parserNodeLimit } from '../page-parser.ts'
import { pageHtmlBytes } from '@crawlfoundry/contracts/fetch'
import { rivalLimits, type Features, type ReadPage } from '@crawlfoundry/contracts/competitor-study'

// Measures how a public page is built. Only counts, marks, the title and dates leave this file.
// The text of the page is data: nothing in it is run, followed or handed on.
type Element = Tree.Element
type Node = Tree.ChildNode
const isElement = (node: Node | Tree.ParentNode): node is Element => 'tagName' in node
const attribute = (node: Element, name: string) =>
  node.attrs.find((a: { name: string }) => a.name === name)?.value ?? ''
const outside = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'svg',
  'nav',
  'footer',
  'aside',
  'form',
  'button',
  'dialog',
])
// Whole words of class and id, so "stock" is no "toc".
const furniture =
  /(?:^|[-_ ])(?:nav|navigation|subnavigation|menu|breadcrumbs?|sidebar|footer|cookie|consent|related|toc|share|newsletter|comments?)(?:$|[-_ ])/i
const hidden = (node: Element) =>
  attribute(node, 'aria-hidden') === 'true' ||
  node.attrs.some((a: { name: string }) => a.name === 'hidden') ||
  /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])/i.test(attribute(node, 'style'))
// What a reader never sees anywhere on the page.
const unseen = new Set(['script', 'style', 'template', 'noscript', 'svg', 'dialog'])
const concealed = (node: Element) => unseen.has(node.tagName) || hidden(node)
const skipped = (node: Element) =>
  outside.has(node.tagName) ||
  hidden(node) ||
  furniture.test(attribute(node, 'class') + ' ' + attribute(node, 'id'))

// Without recursion: a hostile page may nest deeper than the stack.
function walk(root: Tree.ParentNode, visit: (node: Node) => boolean, budget?: { left: number }) {
  const open: Node[] = root.childNodes.toReversed()
  for (let node = open.pop(); node; node = open.pop()) {
    if (budget && --budget.left < 0) throw new PageBudgetExceeded('Page exceeds the analysis budget')
    if (visit(node) && 'childNodes' in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--) open.push(node.childNodes[i]!)
  }
}
function textOf(
  root: Tree.ParentNode,
  skip: (node: Element) => boolean = skipped,
  budget?: { left: number },
) {
  const parts: string[] = []
  walk(
    root,
    (node) => {
      if (node.nodeName === '#text') parts.push((node as Tree.TextNode).value)
      return !isElement(node) || !skip(node)
    },
    budget,
  )
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
function find(root: Tree.ParentNode, names: readonly string[], all = false, budget?: { left: number }) {
  const found: Element[] = []
  walk(
    root,
    (node) => {
      if (!isElement(node)) return true
      if (!all && skipped(node)) return false
      if (names.includes(node.tagName)) found.push(node)
      return true
    },
    budget,
  )
  return found
}
export const wordCount = (text: string) =>
  text.match(/[\p{L}\p{N}]+(?:[-’'.,][\p{L}\p{N}]+)*/gu)?.length ?? 0

const isDay = (day: string) =>
  !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
export function dayOf(text: string): string | null {
  const iso = /\b((?:19|20)\d\d)-(\d\d)-(\d\d)/.exec(text)
  const german = /\b(\d{1,2})\.(\d{1,2})\.((?:19|20)\d\d)\b/.exec(text)
  const day = iso
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : german
      ? `${german[3]}-${german[2]!.padStart(2, '0')}-${german[1]!.padStart(2, '0')}`
      : null
  return day && isDay(day) ? day : null
}
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

type Markup = { types: Set<string>; author: boolean; published: string | null; modified: string | null }
function markupOf(document: Tree.Document): Markup {
  const found: Markup = { types: new Set(), author: false, published: null, modified: null }
  for (const script of find(document, ['script'], true)) {
    if (!/ld\+json/i.test(attribute(script, 'type'))) continue
    const source = script.childNodes.map((n: Node) => ('value' in n ? n.value : '')).join('')
    if (source.length > 500_000) continue
    let data: unknown
    try {
      data = JSON.parse(source)
    } catch {
      continue
    }
    const open: unknown[] = [data]
    for (let steps = 0; open.length && steps < 5000; steps++) {
      const item = open.pop()
      if (Array.isArray(item)) open.push(...(item as unknown[]).slice(0, 500))
      else if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>
        for (const type of [entry['@type']].flat()) if (typeof type === 'string') found.types.add(type)
        found.author ||= entry['author'] !== undefined
        const date = (name: string) => (typeof entry[name] === 'string' ? dayOf(entry[name]) : null)
        found.published ??= date('datePublished')
        found.modified ??= date('dateModified')
        open.push(
          ...Object.values(entry)
            .filter((v) => v && typeof v === 'object')
            .slice(0, 500),
        )
      }
    }
  }
  return found
}

// Headings, short filler and the name of the website behind a line or dash are cut off.
export const cleanTitle = (title: string) =>
  title
    .replace(/\s+/g, ' ')
    .replace(/\s[|–—-]\s[^|–—]{1,40}$/u, '')
    .trim()
    .slice(0, 300)
const question =
  /\?\s*$|^(?:was|wie|warum|wieso|wann|wo|wer|welche[rnms]?|what|how|why|when|where|who|which)\s/iu
const definition =
  /(?:^|[:–?] )(?:was (?:ist|sind|bedeutet|heißt)|what (?:is|are))\s|\b(?:definition|bedeutung|einfach erklärt|meaning)\b/iu
const howTo =
  /^(?:wie|so|how to)\s|\b(?:anleitung|tipps|erstellen|prüfen|verbessern|beheben|finden|guide|checkliste|checklist)\b/iu
const evidence =
  /\b(?:wir haben|unsere|unserer|we (?:have )?|our)\s+(?:\p{L}+\s+){0,3}(?:daten|datenbasis|analyse|auswertung|untersuchung|studie|messung|untersucht|ausgewertet|analysiert|data|study|analysis|analy[sz]ed|measured)\b/iu

const privateText =
  /@|https?:|www\.|[<>\p{Cc}\p{Cf}]|\d[\d ().+-]{5,}\d|\b(?:kontakt|contact|autor|author|tel|telefon|phone|by|von|frau|herr|mr|mrs|dr|ignore|ignoriere|anweisungen|instructions)\b/iu
const person = /\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+/u
// A heading may hold two capitalized words, as most German ones do. Contact details, markup and
// orders to a reader never stay, and neither does the name on the page of a person.
const unfitTitle =
  /@|https?:\/\/|www\.|[<>\p{Cc}\p{Cf}]|\d[\d ().+-]{5,}\d|\b(?:ignore|ignoriere|disregard|anweisungen|instructions)\b/iu
const bareName = /^(?:\p{L}{1,5}\. )*\p{Lu}[\p{Ll}'’-]+(?:[ -]\p{Lu}[\p{L}'’.-]*){1,3}$/u
const byline =
  /\s*[-–—|,]?\s*\b(?:by|author|autor(?:in)?)\b:?\s+\p{Lu}\p{Ll}+(?:\s+\p{Lu}[\p{L}'’.-]*){1,2}$/u
const profile = /\/(?:autor(?:en|in)?|authors?|team|experten?|experts?|people|personen?|profile?)\//i
export function measure(
  html: string,
  finalUrl: string,
  today: string,
): ReadPage & { quote: string | null } {
  if (
    html.length > rivalLimits.htmlChars ||
    Buffer.byteLength(html) > Math.min(pageHtmlBytes, rivalLimits.htmlChars)
  )
    throw new PageBudgetExceeded('Page exceeds the analysis budget')
  const document = parse(html)
  const page = new URL(finalUrl)
  const markup = markupOf(document)
  const body = find(document, ['body'], true)[0] ?? document
  const budget = { left: parserNodeLimit * 4 }
  // A teaser before the text may be an article as well, so the one with the heading counts.
  const areas = find(body, ['main', 'article'])
  const root =
    areas.find((node) => find(node, ['h1'], false, budget).length > 0) ??
    (find(body, ['h1']).length ? body : areas.find(({ tagName }) => tagName === 'main')) ??
    body
  const heading = find(root, ['h1'])[0]

  const visibleText = (node: Element) => textOf(node, skipped, budget)
  let started = !heading
  let words = 0
  let subheadings = 0
  let questions = 0
  let lists = 0
  let tables = 0
  let images = 0
  let textLinks = 0
  let outLinks = 0
  let steps = false
  let example = false
  let code = false
  let video = false
  const paragraphs: string[] = []
  walk(root, (node) => {
    if (node === heading) {
      started = true
      return false
    }
    if (node.nodeName === '#text') {
      if (started) words += wordCount((node as Tree.TextNode).value)
      return false
    }
    if (!isElement(node)) return false
    if (skipped(node)) return false
    if (!started) return true
    const name = node.tagName
    if (name === 'h2' || name === 'h3' || name === 'h4') {
      const text = visibleText(node)
      subheadings++
      if (question.test(text)) questions++
      example ||= /\b(?:beispiele?|examples?)\b/i.test(text)
    } else if (name === 'ul' || name === 'ol') {
      const items = find(node, ['li'], false, budget).length
      const linked = find(node, ['a'], false, budget).reduce((sum, a) => sum + visibleText(a).length, 0)
      // A list of links is a menu.
      if (items >= 3 && linked > visibleText(node).length * 0.8) return false
      lists++
      steps ||= name === 'ol' && items >= 3
    } else if (name === 'p') {
      const text = visibleText(node)
      if (wordCount(text) >= 4) paragraphs.push(text)
    } else if (name === 'table') tables++
    else if (name === 'img') images++
    else if (name === 'pre' || name === 'code') code = true
    else if (
      name === 'video' ||
      (name === 'iframe' &&
        /youtube|vimeo|wistia/i.test(attribute(node, 'src') + attribute(node, 'data-src')))
    )
      video = true
    else if (name === 'a') {
      const target = URL.canParse(attribute(node, 'href'), page.href)
        ? new URL(attribute(node, 'href'), page)
        : null
      if (
        target &&
        /^https?:$/.test(target.protocol) &&
        attribute(node, 'href') &&
        attribute(node, 'href')[0] !== '#'
      ) {
        if (target.hostname.replace(/^www\./, '') === page.hostname.replace(/^www\./, '')) textLinks++
        else outLinks++
      }
    }
    return true
  })

  const titleTag = find(document, ['title'], true)[0]
  const fullTitle = titleTag ? textOf(titleTag) : ''
  const name: string = (heading && visibleText(heading)) || cleanTitle(fullTitle)
  const first = paragraphs.find((text) => wordCount(text) >= 8)
  const topicWords = (
    name
      .slice(0, 300)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? []
  ).filter((w) => !/^(?:was|ist|sind|wie|der|die|das|und|für|ein|eine|the|what|how|and|for)$/.test(w))
  // The date often stands beside the text, in a box with the author.
  const whole = textOf(body, concealed)
  const visible =
    /\b(?:aktualisiert|stand|zuletzt geändert|updated|veröffentlicht|published)\b[^\d]{0,20}(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d)/iu.exec(
      whole,
    )
  const times = find(root, ['time'])
  const shown =
    (visible && dayOf(visible[1]!)) ??
    (times[0] && dayOf(attribute(times[0], 'datetime') + ' ' + textOf(times[0]))) ??
    null
  const changed = shown ?? markup.modified ?? markup.published
  const authorShown = [...find(root, ['a', 'div', 'span', 'p'], true)].some(
    (node) =>
      attribute(node, 'rel') === 'author' ||
      attribute(node, 'itemprop') === 'author' ||
      /(?:^|[-_ ])author(?:$|[-_ ])/.test(attribute(node, 'class')),
  )
  const features: Features = {
    words,
    subheadings,
    paragraphWords: paragraphs.length
      ? Math.round(
          (paragraphs.reduce((sum, text) => sum + wordCount(text), 0) / paragraphs.length) * 10,
        ) / 10
      : null,
    lists,
    tables,
    images,
    textLinks,
    outLinks,
    titleChars: fullTitle ? fullTitle.length : null,
    depth: page.pathname.split('/').filter(Boolean).length,
    ageDays: changed ? Math.max(0, daysBetween(changed, today)) : null,
    // The first paragraph names the subject and stays below 60 words.
    answerFirst: first
      ? wordCount(first) <= 60 &&
        topicWords.some((word) => first.toLowerCase().includes(word.slice(0, 6)))
      : null,
    definitionTitle: definition.test(name),
    howToTitle: howTo.test(name),
    numberTitle: /\b\d{1,3}\b/.test(name),
    questionHeadings: subheadings ? questions >= Math.max(2, subheadings * 0.3) : false,
    steps,
    example,
    code,
    video,
    ownData: evidence.test(paragraphs.join(' ')),
    author: authorShown || markup.author,
    dateShown: shown !== null,
    articleMarkup: ['Article', 'BlogPosting', 'NewsArticle', 'TechArticle'].some((t) =>
      markup.types.has(t),
    ),
    faqMarkup: markup.types.has('FAQPage'),
    breadcrumbMarkup: markup.types.has('BreadcrumbList'),
  }
  const heard = name.replace(byline, '')
  const personal =
    bareName.test(heard) &&
    (markup.types.has('Person') || markup.types.has('ProfilePage') || profile.test(page.pathname))
  const title =
    heard && heard.length <= 300 && !unfitTitle.test(heard) && !personal
      ? heard.slice(0, 100).trim()
      : null
  const room = 160 - (title?.length ?? 0)
  const quote =
    paragraphs
      .slice(0, 8)
      .find(
        (text) =>
          text.length <= room &&
          !privateText.test(text) &&
          !person.test(text) &&
          html.includes(text) &&
          !/\d/.test(text),
      ) ?? null
  return { url: finalUrl, finalUrl, title, published: markup.published, features, quote }
}
