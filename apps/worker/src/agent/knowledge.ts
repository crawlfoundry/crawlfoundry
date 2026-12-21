import type { KnowledgePort } from '@crawlfoundry/core/agent-loop'
import {
  getChapter,
  getRule,
  knowledgeVersion,
  listTopics,
  readSkill,
  searchKnowledge,
} from '@crawlfoundry/knowledge'

// The bundled SEO knowledge base for agents. Offline, read-only and free.
export function knowledgePort(): KnowledgePort {
  return {
    version: knowledgeVersion().version,
    search: (query, limit) => searchKnowledge(query, { limit }),
    rule: (id) => getRule(id),
    chapter: (topic, chapter) => getChapter(topic, chapter),
    topics: () =>
      listTopics().map((t) => ({
        topic: t.topic,
        title: t.title,
        summary: t.summary,
        prefix: t.prefix,
        chapters: t.chapters.map((c) => ({ id: c.id, title: c.title })),
      })),
    skill: (skill, part) => readSkill(skill, part),
  }
}
