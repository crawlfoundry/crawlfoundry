/**
 * The SEO knowledge base: a pinned, unmodified copy of seo-evidence-skills (CC BY 4.0, see NOTICE)
 * and the guides of this product under its own license. Everything runs offline from the bundled corpus. Read-only and free, so callers need no budget.
 */
import corpus from './corpus.json' with { type: 'json' }
import packed from './guides.json' with { type: 'json' }
import {
  pageMarkdown,
  parseIndex,
  parseReferenceOnly,
  parseSkill,
  parseTopic,
  type KnowledgeChapter,
  type KnowledgeRule,
  type KnowledgeSource,
  type KnowledgeTier,
  type ParsedSkill,
  type ParsedTopic,
} from './parse.ts'

export type { KnowledgeChapter, KnowledgeRule, KnowledgeSource, KnowledgeTier }

/**
 * How a program does recurring work with the tools of Crawl Foundry, by name. They are part of the
 * product and not of the pinned copy in content/. tools/pack-guides.mjs packs them.
 */
export const guides: Readonly<Record<string, string>> = packed.files

/** A topic or skill is served in at most this many parts. */
export const KNOWLEDGE_MAX_PARTS = 20
/** Upper bound of one part in bytes. */
export const KNOWLEDGE_PART_BYTES = 24_000

export interface KnowledgeVersion {
  /** Upstream version and short commit, for example 2.2.1+c8f965f. Stable for one pin. */
  readonly version: string
  readonly upstreamVersion: string
  readonly commit: string
  readonly repository: string
  readonly license: string
}

/** Whom to name for a text and under which license it may be passed on. */
export interface KnowledgeOrigin {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly repository: string
}

export interface KnowledgeTopicSummary {
  readonly topic: string
  readonly title: string
  readonly summary: string
  readonly whenToRead: string
  readonly lastReviewed: string
  /** Rule ID prefix, for example CAN for cannibalization. */
  readonly prefix: string | null
  readonly ruleCount: number
  readonly partCount: number
  readonly chapters: readonly {
    readonly id: string
    readonly title: string
    readonly ruleCount: number
  }[]
}

export interface KnowledgeSkillSummary {
  readonly skill: string
  /** A guide of this product and no part of the copied collection. */
  readonly own: boolean
  readonly description: string
  readonly version: string | null
  readonly ruleIds: readonly string[]
  readonly partCount: number
}

export interface KnowledgePart {
  readonly kind: 'topic' | 'skill'
  readonly id: string
  readonly version: string
  readonly part: number
  readonly partCount: number
  readonly nextPart: number | null
  readonly markdown: string
}

export interface KnowledgeChapterDetail extends KnowledgeChapter {
  readonly topic: string
  readonly version: string
}

export interface KnowledgeRuleDetail extends KnowledgeRule {
  readonly topicTitle: string
  readonly chapterTitle: string
  /** The cited sources of the topic's source table. */
  readonly sourceDetails: readonly KnowledgeSource[]
  readonly version: string
}

export interface KnowledgeHit {
  readonly kind: 'topic' | 'chapter' | 'rule' | 'skill'
  /** Topic name, chapter ID, rule ID or skill name. */
  readonly id: string
  readonly topic: string | null
  readonly title: string
  readonly snippet: string
  /** A guide of this product and no part of the copied collection. */
  readonly own: boolean
  readonly score: number
}

interface Searchable {
  readonly hit: Omit<KnowledgeHit, 'score' | 'own'>
  readonly title: string
  readonly text: string
}

interface Library {
  readonly topics: ReadonlyMap<string, ParsedTopic>
  readonly skills: ReadonlyMap<string, ParsedSkill>
  readonly rules: ReadonlyMap<string, KnowledgeRule>
  readonly searchable: readonly Searchable[]
}

const VERSION: KnowledgeVersion = {
  version: corpus.version,
  upstreamVersion: corpus.upstreamVersion,
  commit: corpus.commit,
  repository: corpus.repository,
  license: corpus.license,
}

/** The copied collection, and the guides that belong to this product (LICENSE in the repository). */
export const origins: { readonly collection: KnowledgeOrigin; readonly own: KnowledgeOrigin } = {
  collection: {
    name: 'SEO Evidence Skills',
    ...{ version: corpus.version, license: corpus.license, repository: corpus.repository },
  },
  own: {
    name: 'Crawl Foundry',
    ...{ version: packed.version, license: packed.license, repository: packed.repository },
  },
}
/** Whether a skill is a guide of this product. */
export const isGuide = (skill: string): boolean => Object.hasOwn(guides, skill)

// The missing path is a field, the message stays constant (docs/adr/0013-errors.md).
export class MissingCorpusFile extends Error {
  readonly path: string
  constructor(path: string) {
    super('The knowledge corpus lacks a file')
    this.name = 'MissingCorpusFile'
    this.path = path
  }
}

function text(path: string): string {
  const value = corpus.files[path]
  if (value === undefined) throw new MissingCorpusFile(path)
  return value
}

function snippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > 280 ? flat.slice(0, 279).trimEnd() + '…' : flat
}

let library: Library | undefined

function load(): Library {
  if (library) return library
  const index = parseIndex(text('knowledge/README.md'))
  const referenceOnly = parseReferenceOnly(corpus.files['knowledge/reference-only.md'] ?? '')
  const topics = new Map<string, ParsedTopic>()
  const rules = new Map<string, KnowledgeRule>()
  const searchable: Searchable[] = []
  for (const entry of index.topics) {
    const topic = parseTopic(entry.topic, text(`knowledge/${entry.topic}.md`), {
      whenToRead: entry.whenToRead,
      prefix: index.prefixes.get(entry.topic) ?? null,
      referenceOnly,
    })
    topics.set(topic.topic, topic)
    searchable.push({
      hit: {
        kind: 'topic',
        id: topic.topic,
        topic: topic.topic,
        title: topic.title,
        snippet: topic.summary,
      },
      title: `${topic.topic} ${topic.title}`.toLowerCase(),
      text: `${topic.summary} ${topic.whenToRead}`.toLowerCase(),
    })
    for (const chapter of topic.chapters) {
      searchable.push({
        hit: {
          kind: 'chapter',
          id: chapter.id,
          topic: topic.topic,
          title: `${topic.title}: ${chapter.title}`,
          snippet: snippet(chapter.markdown.replace(/^## .*\n/, '')),
        },
        title: chapter.title.toLowerCase(),
        text: '',
      })
    }
    for (const rule of topic.rules) {
      rules.set(rule.id, rule)
      searchable.push({
        hit: {
          kind: 'rule',
          id: rule.id,
          topic: topic.topic,
          title: rule.id,
          snippet: snippet(rule.statement),
        },
        title: rule.id.toLowerCase(),
        text: rule.statement.toLowerCase(),
      })
    }
  }
  const skills = new Map<string, ParsedSkill>()
  const texts = new Map(Object.entries(guides))
  for (const path of Object.keys(corpus.files).sort()) {
    const name = /^skills\/([a-z0-9-]+)\/SKILL\.md$/.exec(path)?.[1]
    if (name !== undefined) texts.set(name, text(path))
  }
  for (const [name, markdown] of texts) {
    const skill = parseSkill(name, markdown)
    skills.set(name, skill)
    searchable.push({
      hit: { kind: 'skill', id: name, topic: null, title: name, snippet: snippet(skill.description) },
      title: name.toLowerCase(),
      text: skill.description.toLowerCase(),
    })
  }
  library = { topics, skills, rules, searchable }
  return library
}

const pages = new Map<string, readonly string[]>()

function paged(key: string, markdown: string): readonly string[] {
  let parts = pages.get(key)
  if (!parts) {
    parts = pageMarkdown(markdown, KNOWLEDGE_PART_BYTES)
    pages.set(key, parts)
  }
  return parts
}

function part(
  kind: 'topic' | 'skill',
  id: string,
  markdown: string,
  number: number,
): KnowledgePart | null {
  const parts = paged(kind + ':' + id, markdown)
  const body = Number.isInteger(number) ? parts[number - 1] : undefined
  if (body === undefined) return null
  return {
    kind,
    id,
    version: VERSION.version,
    part: number,
    partCount: parts.length,
    nextPart: number < parts.length ? number + 1 : null,
    markdown: body,
  }
}

/** Version of the bundled knowledge. Record it with every run that read the knowledge. */
export function knowledgeVersion(): KnowledgeVersion {
  return VERSION
}

/** Topics in the order of the upstream index. */
export function listTopics(): readonly KnowledgeTopicSummary[] {
  return [...load().topics.values()].map((topic) => ({
    topic: topic.topic,
    title: topic.title,
    summary: topic.summary,
    whenToRead: topic.whenToRead,
    lastReviewed: topic.lastReviewed,
    prefix: topic.prefix,
    ruleCount: topic.rules.length,
    partCount: paged('topic:' + topic.topic, topic.markdown).length,
    chapters: topic.chapters.map((c) => ({ id: c.id, title: c.title, ruleCount: c.ruleIds.length })),
  }))
}

/** Task skills and the seo-knowledge skill, sorted by name. */
export function listSkills(): readonly KnowledgeSkillSummary[] {
  return [...load().skills.values()].map((skill) => ({
    skill: skill.skill,
    own: isGuide(skill.skill),
    description: skill.description,
    version: skill.version,
    ruleIds: skill.ruleIds,
    partCount: paged('skill:' + skill.skill, skill.markdown).length,
  }))
}

/** One part (1-based) of a topic's markdown, or null for an unknown topic or part. */
export function readTopic(topic: string, number = 1): KnowledgePart | null {
  const found = load().topics.get(topic)
  return found ? part('topic', topic, found.markdown, number) : null
}

/** One part (1-based) of a skill's markdown, or null for an unknown skill or part. */
export function readSkill(skill: string, number = 1): KnowledgePart | null {
  const found = load().skills.get(skill)
  return found ? part('skill', skill, found.markdown, number) : null
}

/** One chapter of a topic by its ID from listTopics, or null. */
export function getChapter(topic: string, chapter: string): KnowledgeChapterDetail | null {
  const found = load()
    .topics.get(topic)
    ?.chapters.find((c) => c.id === chapter)
  return found ? { ...found, topic, version: VERSION.version } : null
}

/** One rule by its ID, for example CAN-001 (case-insensitive), with its cited sources, or null. */
export function getRule(id: string): KnowledgeRuleDetail | null {
  const { rules, topics } = load()
  const rule = rules.get(id.trim().toUpperCase())
  if (!rule) return null
  const topic = topics.get(rule.topic)
  return {
    ...rule,
    topicTitle: topic?.title ?? rule.topic,
    chapterTitle: topic?.chapters.find((c) => c.id === rule.chapter)?.title ?? rule.chapter,
    sourceDetails: rule.sources.flatMap((source) => {
      const found = topic?.sources.get(source)
      return found ? [found] : []
    }),
    version: VERSION.version,
  }
}

/**
 * Simple search over titles and text of topics, chapters, rules and skills. Every word of the query
 * must occur. A rule ID as query returns that rule first.
 */
export function searchKnowledge(
  query: string,
  options: { readonly limit?: number } = {},
): KnowledgeHit[] {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100)
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  const exact = query.trim().toLowerCase()
  const hits: KnowledgeHit[] = []
  for (const item of load().searchable) {
    let score = 0
    for (const term of terms) {
      if (item.title.includes(term)) score += 3
      else if (item.text.includes(term)) score += 1
      else {
        score = 0
        break
      }
    }
    if (score === 0) continue
    if (item.title === exact) score += 100
    hits.push({ ...item.hit, own: item.hit.kind === 'skill' && isGuide(item.hit.id), score })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}
