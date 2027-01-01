import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  BriefFact,
  BriefFactSaved,
  type BriefId,
  type BriefRequest,
  type ContentBriefBody,
} from '@crawlfoundry/contracts/agent/content'
import { WritingPlan } from '@crawlfoundry/contracts/agent/content-api'
import { words } from '@crawlfoundry/contracts/content-signals'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  documents,
  serpBenchmarks,
  serpLookups,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { optional } from './content.ts'
import { prepareBrief, readBrief } from './content-briefs.ts'
import { stem } from './content-facts.ts'
import { topical } from './content-terms.ts'
import { digest } from './digest.ts'
import { store } from './documents.ts'
import { Fault } from './fault.ts'
import { uuidFrom } from './agent-tools.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { commonTopics } from './page-profile.ts'
import { compareResults } from './serp-benchmarks.ts'
import { createTask } from './task-work.ts'
import { enterStatement } from './website-knowledge.ts'

function objective({ keyword, url, market, intent }: ContentBriefBody) {
  const de = market.language === 'de'
  const action = url
    ? de
      ? 'Seite überarbeiten'
      : 'Revise page'
    : de
      ? 'Seite erstellen'
      : 'Create page'
  const aim = {
    informational: de ? 'Frage beantworten' : 'Answer the question',
    transactional: de ? 'Kauf ermöglichen' : 'Help people buy',
    navigational: de ? 'Zum Ziel führen' : 'Guide people to their destination',
    commercial: de ? 'Angebote vergleichen' : 'Compare offers',
  }
  return [action, keyword, intent && aim[intent.value]].filter(Boolean).join(' – ')
}

// The words somebody needs to answer. Two at least, or every fact about the topic would do.
// A question says "schneidet" where the answer says "schneiden".
const root = (word: string) => stem(word).replace(/(?<=.{4})(?:et|st|t)$/u, '')
const subjects = (text: string) =>
  new Set(
    words(text)
      .filter((word) => /^\p{L}{4,}$/u.test(word) && topical(word))
      .map(root),
  )
const answers = (fact: ContentBriefBody['facts'][number], question: string) => {
  if (fact.category !== 'fact') return false
  if (normalize(fact.title) === normalize(question)) return true
  const wanted = subjects(question)
  const said = subjects(fact.title + ' ' + fact.text)
  return wanted.size > 1 && [...wanted].every((word) => said.has(word))
}
type Plan = z.input<typeof WritingPlan>
type PageOne = { shown: Plan['pageOne']; covered: (heading: string) => number | null }
// What the first results have in common, if somebody compared them before. Reads nothing new.
async function pageOne(
  tx: Tx,
  s: Scope,
  { keyword, market }: ContentBriefBody,
): Promise<PageOne | null> {
  const { location, device, language } = market
  const place = { market: market.market, language, device, location: location ?? '' }
  const subject = { normalized: normalize(keyword), place }
  const saved = (await serpLookups.savedAs(tx, s, subject)) ?? null
  const id = await serpBenchmarks.newest(tx, s, subject, saved, true)
  const found = id && (await serpBenchmarks.get(tx, s, id))
  if (!found) return null
  const { compared, measures, others } = compareResults(found.pages, new Map(), 'all')
  if (!compared) return null
  const { lowest, median, highest } = measures.find(({ measure }) => measure === 'words')!
  const profiles = others.flatMap(({ page }) => page.facts ?? [])
  const pages = profiles.map(({ outline, terms, topical: most }) =>
    subjects([...outline.map(({ text }) => text), ...terms.slice(0, most)].join(' ')),
  )
  const own = subjects(keyword)
  return {
    shown: {
      ...{ at: instant(found.measuredAt), compared },
      words:
        lowest === null || median === null || highest === null
          ? null
          : { lowest, median: Math.round(median), highest },
      topics: commonTopics(profiles).slice(0, 20),
    },
    // Every one of these pages names the keyword. Only the other words say that it writes about
    // this heading as well. Finding none of them proves nothing, they may use other words.
    covered(heading) {
      const wanted = [...subjects(heading)].filter((word) => !own.has(word))
      if (!wanted.length || pages.length !== compared) return null
      return pages.filter((page) => wanted.every((word) => page.has(word))).length || null
    },
  }
}

export async function writingPlan(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: BriefRequest,
  briefId?: BriefId,
) {
  const { body } = await prepareBrief(db, actor, site, input)
  const saved = briefId && (await readBrief(db, actor, site, briefId))
  const { keyword, facts, linkTargets, open } = body
  const compared = await moduleQuery(
    'content',
    db,
    actor,
    site,
    z.custom<PageOne | null>(),
    async (tx, s) => {
      const part = await optional(tx, s, 'keywords', (part) => pageOne(part, s, body))
      return part?.value ?? null
    },
  )
  const withheld = body.missing.some((m) => m.part === 'facts' && m.reason === 'no_right')
  const questions = body.questions?.items ?? []
  const asked = questions.length ? questions : [keyword]
  const unanswered = asked.filter((question) => !facts.some((fact) => answers(fact, question)))
  const outline = body.outline.length
    ? body.outline
    : questions.slice(0, 10).map((text) => ({
        heading: text.slice(0, 200).trim().toWellFormed(),
        level: 2 as const,
      }))
  return WritingPlan.parse({
    goal: objective(body),
    ...(saved && isDeepStrictEqual(saved.body, body) && { sameBrief: saved.briefId }),
    volume: body.volume,
    intent: body.intent,
    outline: outline.map((item) => ({ ...item, covered: compared?.covered(item.heading) ?? null })),
    outlineFrom: body.outline.length ? 'own' : questions.length ? 'questions' : null,
    pageOne: compared?.shown ?? null,
    linkTargets,
    open,
    missingFacts: withheld ? null : unanswered,
    ...(body.words && { words: body.words }),
    facts: facts.map(({ at, text, ...fact }) => ({
      ...fact,
      updatedAt: instant(at),
      text:
        fact.category === 'rule' || fact.category === 'tone' ? text : text.slice(0, 400).toWellFormed(),
      shortened: fact.category !== 'rule' && fact.category !== 'tone' && text.length > 400,
    })),
  })
}

type Hands = { reader: Principal; writer: Principal }
// The same answer to the same question is one entry, however often it arrives. What a person
// enters counts as confirmed, also where an agent proposed it before. Nothing confirmed is
// ever changed here.
export async function addBriefFact(
  db: Database,
  { reader, writer }: Hands,
  site: WorkspaceId,
  raw: BriefFact,
) {
  const { keyword, question, text, origin = null } = BriefFact.parse(raw)
  await moduleQuery('content', db, reader, site, z.boolean(), () => Promise.resolve(true))
  const reviewed = writer.kind === 'session'
  const title = question ?? keyword
  return moduleCommand('knowledge', db, writer, site, async (tx, s) => {
    const key = [s.site, normalize(title), text.normalize('NFC').trim()]
    const own = DocumentId.parse(uuidFrom(digest(JSON.stringify(['cf/brief-fact/v1', ...key]))))
    const known = await documents.find(tx, s, 'note', own)
    if (known?.body.kind === 'note' && (known.body.reviewed || !reviewed))
      return BriefFactSaved.parse({ id: known.id, confirmed: known.body.reviewed })
    // The question stays its title: this is how a plan knows what has been answered.
    const save = async (id: DocumentId): Promise<{ id: string }> =>
      reviewed
        ? enterStatement(tx, s, { id, area: 'questions', text }, { title, from: origin })
        : store(tx, s, {
            ...{ id, version: null, title, maximumCents: 0 },
            body: {
              ...{ kind: 'note', category: 'fact', chamber: 'client', tags: [] },
              ...{ origin, content: text, reviewed },
            },
          })
    const stored = await save(own).catch((error: unknown) => {
      // Somebody deleted this entry for good and enters it again, or it says something else by now.
      if (error instanceof Fault && error.code === 'conflict')
        return save(DocumentId.parse(randomUUID()))
      throw error
    })
    return BriefFactSaved.parse({ id: stored.id, confirmed: reviewed })
  })
}

export async function briefTask(
  db: Database,
  { reader, writer }: Hands,
  site: WorkspaceId,
  briefId: BriefId,
) {
  const { body, createdAt } = await readBrief(db, reader, site, briefId)
  const de = body.market.language === 'de'
  // Only a reference crosses into the task. The agent reads facts with its own grants.
  return createTask(db, writer, site, {
    from: 'free',
    priority: 'normal',
    task: {
      subject: 'brief:' + briefId,
      measuredAt: createdAt,
      goal: objective({ ...body, intent: null }),
      rationale: de
        ? 'Lies das Briefing und erstelle einen Entwurf. Kennzeichne offene Fragen.'
        : 'Read the brief and prepare a draft. Flag open questions.',
      pages: body.url ? [body.url] : [],
      evidence: [{ label: de ? 'Briefing' : 'Brief', value: briefId }],
      acceptance: [de ? 'Nutze nur bestätigte Fakten.' : 'Use only confirmed facts.'],
    },
  })
}
