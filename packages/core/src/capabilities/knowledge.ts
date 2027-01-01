import { companyText } from './model-orders.ts'
import { createHash } from 'node:crypto'
import {
  Chapter,
  ChapterInput,
  KnowledgeHits,
  KnowledgeSearchInput,
  Remembered,
  RememberInput,
  Rule,
  RuleInput,
  Rules,
  RulesInput,
  SkillInput,
  Skills,
  SkillsInput,
  Text,
  Topic,
  TopicInput,
  Topics,
} from '@crawlfoundry/contracts/agent/project'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { addresses, Fault, storeDocument } from '../index.ts'
import type { Knowledge, KnowledgePart } from './seo-knowledge.ts'
import { z } from 'zod'
import { documentCapabilities, documentTools } from './knowledge-documents.ts'
import { searching, slice } from './paging.ts'
import { area, capability, tool } from './registry.ts'

function found<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Fault('not_found')
  return value
}
const nothing = z.strictObject({})
const cut = (text: string, most: number) => (text.length > most ? text.slice(0, most - 1) + '…' : text)
const text = (
  { isGuide, reference, ownReference }: Knowledge,
  { kind, id, markdown, part, partCount }: KnowledgePart,
) => ({
  reference: kind === 'skill' && isGuide(id) ? ownReference : reference,
  id,
  markdown,
  part,
  parts: partCount,
})

const topics = capability({
  id: 'knowledge.topics',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Themen des SEO-Wissens', en: 'Topics of the SEO knowledge' },
  text: {
    de: 'Listet die Themen der mitgelieferten Wissenssammlung und wann welches hilft.',
    en: 'Lists the topics of the bundled knowledge base and when each of them helps.',
  },
  input: nothing,
  output: Topics,
  rest: { method: 'GET', path: '/knowledge/topics' },
  example: {},
  run: ({ knowledge: { listTopics, reference } }) =>
    Promise.resolve({
      data: {
        reference,
        topics: listTopics().map(({ topic, title, summary, whenToRead, ruleCount, partCount }) => ({
          topic,
          title,
          summary,
          whenToRead,
          ruleCount,
          parts: partCount,
        })),
      },
    }),
})
const topic = capability({
  id: 'knowledge.topic',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Thema des SEO-Wissens lesen', en: 'Read a topic of the SEO knowledge' },
  text: {
    de: 'Liest ein Thema mit seinen Regeln, lange Themen in Teilen.',
    en: 'Reads a topic with its rules, long topics in parts.',
  },
  input: TopicInput,
  output: Topic,
  rest: { method: 'GET', path: '/knowledge/topics/{topic}' },
  example: { topic: 'cannibalization' },
  run: ({ knowledge }, { topic: name, part = 1 }) => {
    const content = found(knowledge.readTopic(name, part))
    const { chapters } = found(knowledge.listTopics().find((entry) => entry.topic === name))
    return Promise.resolve({
      data: { ...text(knowledge, content), chapters: chapters.map((chapter) => ({ ...chapter })) },
    })
  },
})
const chapter = capability({
  id: 'knowledge.chapter',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Kapitel des SEO-Wissens lesen', en: 'Read a chapter of the SEO knowledge' },
  text: { de: 'Liest ein einzelnes Kapitel eines Themas.', en: 'Reads one chapter of a topic.' },
  input: ChapterInput,
  output: Chapter,
  rest: { method: 'GET', path: '/knowledge/topics/{topic}/chapters/{chapter}' },
  example: { topic: 'cannibalization', chapter: 'what-it-is-and-when-it-matters' },
  run: ({ knowledge: { getChapter, reference } }, { topic: name, chapter: id }) => {
    const { title, markdown, ruleIds } = found(getChapter(name, id))
    return Promise.resolve({
      data: { reference, topic: name, id, title, markdown, ruleIds: [...ruleIds] },
    })
  },
})
const rule = capability({
  id: 'knowledge.rule',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Regel mit Quellen lesen', en: 'Read a rule with its sources' },
  text: {
    de: 'Liest eine Regel mit Belegstufe und Quellen.',
    en: 'Reads one rule with how well it is proven and its sources.',
  },
  input: RuleInput,
  output: Rule,
  rest: { method: 'GET', path: '/knowledge/rules/{ruleId}' },
  example: { ruleId: 'CAN-001' },
  run: ({ knowledge: { getRule, reference } }, { ruleId }) => {
    const {
      id,
      topic,
      topicTitle,
      chapter,
      chapterTitle,
      statement,
      tier,
      referenceOnly,
      sourceDetails,
    } = found(getRule(ruleId.toUpperCase()))
    return Promise.resolve({
      data: {
        reference,
        id,
        topic,
        topicTitle,
        chapter,
        chapterTitle,
        statement,
        tier,
        referenceOnly,
        sources: sourceDetails.map((source) => ({ ...source })),
      },
    })
  },
})
const rules = capability({
  id: 'knowledge.rules',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  paged: true,
  usual: 15,
  title: { de: 'Regeln finden', en: 'Find rules' },
  text: {
    de: 'Findet Regeln nach Wörtern, Thema und Belegstufe, die am besten belegten zuerst. Lange Aussagen sind gekürzt.',
    en: 'Finds rules by words, topic and proof, the best proven ones first. Long statements are shortened.',
  },
  input: RulesInput,
  output: Rules,
  rest: { method: 'GET', path: '/knowledge/rules' },
  example: { search: 'title', tier: 'A' },
  run: ({ page, knowledge: { findRules, reference } }, filter) => {
    const { items, ...rest } = slice(page, findRules(searching(filter, 'q')))
    return Promise.resolve({
      ...rest,
      data: {
        reference,
        items: items.map(({ id, topic, chapter, statement, tier }) => ({
          ...{ id, topic, chapter, tier },
          statement: cut(statement, 200),
        })),
      },
    })
  },
})
const search = capability({
  id: 'knowledge.search',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  paged: true,
  usual: 12,
  title: { de: 'SEO-Wissen durchsuchen', en: 'Search the SEO knowledge' },
  text: {
    de: 'Findet Themen, Kapitel, Regeln und Anleitungen zu einem Stichwort.',
    en: 'Finds topics, chapters, rules and skills for a term.',
  },
  input: KnowledgeSearchInput,
  output: KnowledgeHits,
  rest: { method: 'GET', path: '/knowledge/search' },
  example: { search: 'title' },
  run: ({ page, knowledge: { searchKnowledge, reference, ownReference } }, { search }) => {
    const { items, ...rest } = slice(page, searchKnowledge(search, { limit: 100 }))
    return Promise.resolve({
      ...rest,
      data: {
        ...{ reference, ownReference },
        items: items.map(({ kind, id, topic, title, snippet, own }) => ({
          ...{ kind, id, topic, title, snippet, own },
        })),
      },
    })
  },
})
const skills = capability({
  id: 'knowledge.skills',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Anleitungen auflisten', en: 'List skills' },
  text: {
    de: 'Listet die Schritt-für-Schritt-Anleitungen für wiederkehrende SEO-Aufgaben, mit task nur die passenden. Lange Beschreibungen sind gekürzt.',
    en: 'Lists the step by step skills for recurring SEO tasks, with task only the fitting ones. Long descriptions are shortened.',
  },
  input: SkillsInput,
  output: Skills,
  rest: { method: 'GET', path: '/knowledge/skills' },
  example: {},
  run({ knowledge: { findSkills, reference, ownReference } }, { task }) {
    const found = findSkills(task)
    return Promise.resolve({
      data: {
        ...{ reference, ownReference },
        skills: found.map(({ skill, own, description, partCount }) => ({
          ...{ skill, own },
          // The whole list stays short, the few fitting ones say more.
          description: cut(description, task ? 150 : 90),
          parts: partCount,
        })),
      },
      ...(!found.length && {
        missing: [
          {
            ...{ fields: ['skills'], reason: 'nothing_found' as const },
            next: 'No skill shares a word with this task. Without task the answer is the whole list.',
          },
        ],
      }),
    })
  },
})
const skill = capability({
  id: 'knowledge.skill',
  own: ['strategist', 'content_maker'],
  right: 'read',
  reach: 'connection',
  title: { de: 'Anleitung lesen', en: 'Read a skill' },
  text: {
    de: 'Liest eine Anleitung, lange Anleitungen in Teilen.',
    en: 'Reads one skill, long ones in parts.',
  },
  input: SkillInput,
  output: Text,
  rest: { method: 'GET', path: '/knowledge/skills/{skill}' },
  example: { skill: 'seo-keyword-research' },
  run: ({ knowledge }, { skill: name, part = 1 }) =>
    Promise.resolve({ data: text(knowledge, found(knowledge.readSkill(name, part))) }),
})

// The same entry twice is one entry: its ID follows from what it says.
function entryId(site: string, entry: object) {
  const hash = createHash('sha256')
    .update(JSON.stringify([site, entry]))
    .digest('hex')
  return DocumentId.parse(
    [
      hash.slice(0, 8),
      hash.slice(8, 12),
      '8' + hash.slice(13, 16),
      '8' + hash.slice(17, 20),
      hash.slice(20, 32),
    ].join('-'),
  )
}
const remember = capability({
  id: 'knowledge.remember',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Wissen festhalten', en: 'Remember something' },
  text: {
    de: 'Hält eine Entscheidung, ein Ziel, eine Regel oder einen Fakt zur Website fest. Was für alle künftigen Arbeiten gilt, ist eine Regel, was einmal für einen Fall festgelegt wurde, eine Entscheidung. Der Eintrag erscheint im Bereich Wissen und wartet dort auf die Bestätigung durch eine Person.',
    en: 'Stores a decision, goal, rule or fact about the website. What all future work has to follow is a rule, what was settled once for one case is a decision. The entry appears in the knowledge area, where a person confirms it.',
  },
  input: RememberInput,
  output: Remembered,
  untrusted: ['title'],
  rest: { method: 'POST', path: '/knowledge/entries' },
  example: {
    category: 'decision',
    title: 'Blog before category pages',
    text: 'The blog comes first because the shop software changes in spring.',
    origin: 'Call with the customer',
  },
  async run({ db, actor, site }, entry) {
    const { category, title, text, origin = null, tags = [], validUntil } = entry
    const stored = await storeDocument(db, actor, site.id, {
      id: entryId(site.id, entry),
      version: null,
      title,
      maximumCents: 0,
      body: {
        kind: 'note',
        category,
        chamber: 'client',
        content: text,
        origin,
        tags,
        reviewed: false,
        ...(validUntil && { validUntil }),
      },
    })
    return {
      data: { id: stored.id, title: stored.title, category, confirmed: false },
      asOf: stored.updatedAt,
      source: 'entered',
      link: addresses.sitePaths.knowledge,
    }
  },
})

export const knowledge = area(
  'knowledge',
  { de: 'Wissen', en: 'Knowledge' },
  {
    tools: [
      tool(
        {
          name: 'seo_knowledge',
          core: true,
          title: { de: 'SEO-Wissen lesen', en: 'Read the SEO knowledge' },
          text: {
            de: 'Mitgelieferte Sammlung belegter SEO-Regeln und Anleitungen, für alle Websites gleich. search findet Stellen, rules filtert Regeln, rule nennt Belege, skill liefert den Ablauf einer Aufgabe. Was über den Kunden bekannt ist, steht in knowledge_get.',
            en: 'Bundled collection of proven SEO rules and skills, the same for every website. search finds passages, rules filters rules, rule names its proof, skill gives the steps of a task. What is known about the client is in knowledge_get.',
          },
        },
        { view: { topics, topic, chapter, rules, rule, search, skills, skill } },
      ),
      tool(
        { name: 'project_remember', core: true, title: remember.title, text: remember.text },
        remember,
      ),
      ...documentTools,
    ],
    rest: [...documentCapabilities, companyText],
  },
)
