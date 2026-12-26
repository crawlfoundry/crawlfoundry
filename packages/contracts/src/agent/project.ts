import { z } from 'zod'
import { DocumentTitle, Note, plainText } from '../documents.ts'
import { Id, StoredDay, searchTerm } from './common.ts'

// The bundled SEO knowledge (packages/knowledge) and the entries of a website that
// a program may add. A person confirms them.
const text = z.string()
// Whoever quotes a text names this: the copied collection, or Crawl Foundry for its own guides.
const reference = z.strictObject({ name: text, version: text, license: text, repository: text })
// Where copied texts and own guides stand beside each other, entries with own are guides.
const both = { reference, ownReference: reference }
const slug = z.string().regex(/^[a-z0-9-]{1,80}$/)
const part = z.int().min(1).max(20).optional().describe('Part of a long text, 1 if left out.')
export const Text = z.strictObject({
  reference,
  id: text,
  markdown: text,
  part: z.int(),
  parts: z.int(),
})
export const Topics = z.strictObject({
  reference,
  topics: z.array(
    z.strictObject({
      topic: text,
      title: text,
      summary: text,
      whenToRead: text,
      ruleCount: z.int(),
      parts: z.int(),
    }),
  ),
})
export const TopicInput = z.strictObject({ topic: slug, part })
export const Topic = Text.extend({
  chapters: z.array(z.strictObject({ id: text, title: text, ruleCount: z.int() })),
})
export const ChapterInput = z.strictObject({ topic: slug, chapter: slug })
export const Chapter = z.strictObject({
  reference,
  topic: text,
  id: text,
  title: text,
  markdown: text,
  ruleIds: z.array(text),
})
export const RuleInput = z.strictObject({
  ruleId: z
    .string()
    .regex(/^[A-Za-z]{2,8}-\d{1,4}$/)
    .describe('For example CAN-001.'),
})
export const Rule = z.strictObject({
  reference,
  id: text,
  topic: text,
  topicTitle: text,
  chapter: text,
  chapterTitle: text,
  statement: text,
  // How well the rule is proven.
  tier: text.nullable(),
  referenceOnly: z.boolean(),
  sources: z.array(
    z.strictObject({
      id: text,
      kind: text,
      date: text,
      title: text,
      publisher: text,
      link: text,
    }),
  ),
})
export const RulesInput = z.strictObject({
  search: searchTerm(200, 2).optional().describe('Every word must occur.'),
  topic: slug.optional(),
  tier: z.enum(['A', 'B', 'C', 'D']).optional().describe('A Google, B studies, C practitioners, D one.'),
})
export const Rules = z.strictObject({
  reference,
  items: z.array(
    // The beginning of the statement. The view rule has all of it.
    Rule.pick({ id: true, topic: true, chapter: true, statement: true, tier: true }),
  ),
})
export const KnowledgeSearchInput = z.strictObject({
  search: searchTerm(200, 2).describe('Every word must occur.'),
})
export const KnowledgeHits = z.strictObject({
  ...both,
  items: z.array(
    z.strictObject({
      kind: z.enum(['topic', 'chapter', 'rule', 'skill']),
      id: text,
      topic: text.nullable(),
      title: text,
      snippet: text,
      own: z.boolean(),
    }),
  ),
})
export const SkillsInput = z.strictObject({
  task: z.string().trim().min(2).max(200).optional().describe('Only skills that fit these words.'),
})
export const Skills = z.strictObject({
  ...both,
  skills: z.array(z.strictObject({ skill: text, description: text, parts: z.int(), own: z.boolean() })),
})
export const SkillInput = z.strictObject({ skill: slug, part })

export const RememberInput = z.strictObject({
  category: z
    .enum(['decision', 'goal', 'rule', 'fact'])
    .describe(
      'decision: settled once for one case, with the reason, such as "blog before category pages". rule: applies to all future work, such as "always address clients formally". goal: what is to be reached. fact: how things are. In doubt: if later texts or tasks must follow it, it is a rule.',
    ),
  title: DocumentTitle,
  text: plainText(4000),
  origin: Note.shape.origin.optional().describe('Where it comes from, such as a person or a source.'),
  tags: Note.shape.tags.optional(),
  validUntil: StoredDay.optional(),
})
export const Remembered = z.strictObject({
  id: Id,
  title: text,
  category: RememberInput.shape.category,
  // Always false here. A person confirms entries in the app.
  confirmed: z.boolean(),
})
