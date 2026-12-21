/**
 * Parsing of the seo-evidence-skills format: one markdown file per topic with frontmatter, chapters
 * under `## ` headings, rules as list items that start with an ID and end with an evidence tag, and a
 * `## Sources` table. Mirrors scripts/lib.mjs of the upstream repository.
 */

export type KnowledgeTier = 'A' | 'B' | 'C' | 'D'

export interface KnowledgeSource {
  readonly id: string
  readonly kind: string
  readonly date: string
  readonly title: string
  readonly publisher: string
  readonly link: string
}

export interface KnowledgeRule {
  readonly id: string
  readonly topic: string
  readonly chapter: string
  /** The rule without its ID and evidence tag. */
  readonly statement: string
  /** Evidence tier. Method rules of the update policy carry none. */
  readonly tier: KnowledgeTier | null
  readonly sources: readonly string[]
  /** Kept as reference, applied by no task skill (knowledge/reference-only.md). */
  readonly referenceOnly: boolean
}

export interface KnowledgeChapter {
  /** Slug of the `## ` heading, `overview` for the text before the first heading. */
  readonly id: string
  readonly title: string
  readonly markdown: string
  readonly ruleIds: readonly string[]
}

export interface ParsedTopic {
  readonly topic: string
  readonly title: string
  readonly summary: string
  readonly whenToRead: string
  readonly lastReviewed: string
  readonly prefix: string | null
  readonly markdown: string
  readonly chapters: readonly KnowledgeChapter[]
  readonly rules: readonly KnowledgeRule[]
  readonly sources: ReadonlyMap<string, KnowledgeSource>
}

export interface ParsedSkill {
  readonly skill: string
  readonly description: string
  readonly version: string | null
  readonly ruleIds: readonly string[]
  readonly markdown: string
}

const RULE_LINE = /^- `([A-Z]{3}-\d{3})` (.*)$/
const RULE_TAG = /\s*\[([ABCD])(?:; (S\d+(?:, S\d+)*))?\]$/
const SOURCE_ROW = /^\| (S\d+) \|/

interface Frontmatter {
  readonly fields: ReadonlyMap<string, string>
  readonly metadata: ReadonlyMap<string, string>
}

function unquote(value: string): string {
  return value.replace(/^"(.*)"$/, '$1')
}

export function frontmatter(text: string): Frontmatter {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? ''
  const fields = new Map<string, string>()
  const metadata = new Map<string, string>()
  let nested = false
  for (const line of block.split('\n')) {
    const top = /^([a-z_-]+):\s?(.*)$/.exec(line)
    if (top?.[1] !== undefined) {
      fields.set(top[1], unquote(top[2] ?? ''))
      nested = top[1] === 'metadata'
      continue
    }
    const inner = /^\s+([a-z_-]+):\s?(.*)$/.exec(line)
    if (nested && inner?.[1] !== undefined) metadata.set(inner[1], unquote(inner[2] ?? ''))
  }
  return { fields, metadata }
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  )
}

function cells(line: string): string[] {
  return line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim())
}

/** Topic index of knowledge/README.md: topic, when to read it and the rule ID prefixes. */
export function parseIndex(readme: string): {
  readonly topics: readonly { readonly topic: string; readonly whenToRead: string }[]
  readonly prefixes: ReadonlyMap<string, string>
} {
  const section = /^## Topics\n([\s\S]*?)(?=\n## |(?![\s\S]))/m.exec(readme)?.[1] ?? ''
  const topics = [...section.matchAll(/^- \[([a-z0-9-]+)\]\([a-z0-9-]+\.md\): (.+)$/gm)].map((m) => ({
    topic: m[1] ?? '',
    whenToRead: m[2] ?? '',
  }))
  const prefixes = new Map<string, string>()
  for (const m of readme.matchAll(/^\| ([A-Z]{3}) \| ([a-z0-9-]+) \|$/gm)) {
    if (m[1] && m[2]) prefixes.set(m[2], m[1])
  }
  return { topics, prefixes }
}

/** Rule IDs listed in knowledge/reference-only.md. */
export function parseReferenceOnly(text: string): ReadonlySet<string> {
  return new Set([...text.matchAll(/^- `([A-Z]{3}-\d{3})` /gm)].map((m) => m[1] ?? ''))
}

export function parseTopic(
  topic: string,
  markdown: string,
  context: {
    readonly whenToRead: string
    readonly prefix: string | null
    readonly referenceOnly: ReadonlySet<string>
  },
): ParsedTopic {
  const { fields } = frontmatter(markdown)
  const chapters: { id: string; title: string; lines: string[]; ruleIds: string[] }[] = []
  const rules: KnowledgeRule[] = []
  const sources = new Map<string, KnowledgeSource>()
  const used = new Set<string>()
  let chapter = { id: 'overview', title: 'Overview', lines: [] as string[], ruleIds: [] as string[] }
  chapters.push(chapter)
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, '')
  for (const line of body.split('\n')) {
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim()
      let id = slug(title)
      for (let n = 2; used.has(id) || id === 'overview'; n++) id = slug(title) + '-' + n
      used.add(id)
      chapter = { id, title, lines: [], ruleIds: [] }
      chapters.push(chapter)
    }
    chapter.lines.push(line)
    if (chapter.id === 'sources') {
      if (SOURCE_ROW.test(line)) {
        const [id = '', kind = '', , date = '', title = '', publisher = '', link = ''] = cells(line)
        sources.set(id, { id, kind, date, title, publisher, link })
      }
      continue
    }
    const rule = RULE_LINE.exec(line)
    if (rule?.[1] === undefined) continue
    const rest = rule[2] ?? ''
    const tag = RULE_TAG.exec(rest)
    const tier = tag?.[1]
    rules.push({
      id: rule[1],
      topic,
      chapter: chapter.id,
      statement: tag ? rest.slice(0, tag.index) : rest,
      tier: tier === 'A' || tier === 'B' || tier === 'C' || tier === 'D' ? tier : null,
      sources: tag?.[2]?.split(', ') ?? [],
      referenceOnly: context.referenceOnly.has(rule[1]),
    })
    chapter.ruleIds.push(rule[1])
  }
  return {
    topic,
    title: fields.get('title') ?? topic,
    summary: fields.get('summary') ?? '',
    whenToRead: context.whenToRead,
    lastReviewed: fields.get('last_reviewed') ?? '',
    prefix: context.prefix,
    markdown,
    chapters: chapters
      .map((c) => ({
        id: c.id,
        title: c.title,
        markdown: c.lines.join('\n').trim() + '\n',
        ruleIds: c.ruleIds,
      }))
      .filter((c) => c.markdown.trim() !== ''),
    rules,
    sources,
  }
}

export function parseSkill(skill: string, markdown: string): ParsedSkill {
  const { fields, metadata } = frontmatter(markdown)
  const section =
    /^## Rules this skill applies\n([\s\S]*?)(?=\n## |(?![\s\S]))/m.exec(markdown)?.[1] ?? ''
  return {
    skill,
    description: fields.get('description') ?? '',
    version: metadata.get('version') ?? null,
    ruleIds: [...new Set([...section.matchAll(/\b([A-Z]{3}-\d{3})\b/g)].map((m) => m[1] ?? ''))],
    markdown,
  }
}

const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).length

/**
 * Splits markdown into parts of at most `maxBytes`, at blank lines and, inside a longer block, at line
 * ends. Joined again the parts give the original text.
 */
export function pageMarkdown(markdown: string, maxBytes: number): string[] {
  const segments = markdown
    .split(/(?<=\n\n)/)
    .flatMap((segment) => (bytes(segment) > maxBytes ? segment.split(/(?<=\n)/) : [segment]))
  const parts: string[] = []
  let current = ''
  for (const segment of segments) {
    if (current !== '' && bytes(current) + bytes(segment) > maxBytes) {
      parts.push(current)
      current = ''
    }
    current += segment
  }
  if (current !== '' || parts.length === 0) parts.push(current)
  return parts
}
