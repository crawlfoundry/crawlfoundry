import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StepTask,
  type ContentPage,
  type LinkSuggestion,
  type LinkSuggestionId,
  type PageScore,
  type StepAction,
} from '@crawlfoundry/contracts/agent/content'
import { ruleText } from '@crawlfoundry/contracts/audit-export'
import { careTexts } from '@crawlfoundry/contracts/content-signals'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { CreateTask } from '@crawlfoundry/contracts/task-work'
import {
  content,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { openLinks } from './content-links.ts'
import { pageScore } from './content-opportunities.ts'
import { contentKey, decided, describe, inventory, namedPage, type Inventory } from './content.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { openTask } from './task-work.ts'

// Care of pages and missing links as tasks of the Action Center. A page or a link is one
// task, however often and by whom it is asked for. The task keeps the figures behind it.

type Language = 'de' | 'en'
type Texts = readonly [de: string, en: string]
const Planned = z.array(z.strictObject({ id: z.string(), task: CreateTask, findingKey: z.string() }))
type Planned = z.input<typeof Planned>
const priority = { high: 'high', medium: 'normal', low: 'low' } as const
const linkReasons: Record<LinkSuggestion['reason'], Texts> = {
  same_query: [
    'Beide Seiten erscheinen für dieselbe Suchanfrage.',
    'Both pages are found for the same query.',
  ],
  query_in_source: [
    'Die Wörter einer Suchanfrage der Zielseite stehen schon auf der verlinkenden Seite.',
    'The words of a query of the target page already stand on the linking page.',
  ],
  shared_words: [
    'Titel und Adresse beider Seiten nennen dasselbe Thema.',
    'Title and address of both pages name the same topic.',
  ],
}
const short = (path: string) => (path.length > 200 ? path.slice(0, 199) + '…' : path)
const day = (at: number) => new Date(at).toISOString().slice(0, 10)

function wording(language: Language, { audit, search }: Inventory['basis']) {
  const say = ([de, en]: Texts) => (language === 'de' ? de : en)
  // A figure nobody measured is left out.
  const stated = (label: Texts, value: string | number | null | undefined) =>
    value == null || value === ''
      ? []
      : [
          {
            label: say(label),
            value: typeof value === 'number' ? Math.round(value * 10) / 10 : value.slice(0, 300),
          },
        ]
  return {
    say,
    stated,
    // How old the figures are.
    age: [
      ...stated(
        ['Zeitraum der Suchdaten', 'Period of the search data'],
        search && search.period.from + ' – ' + search.period.to,
      ),
      ...stated(['Stand des Audits', 'Date of the audit'], audit && day(audit.checkedAt)),
    ],
  }
}

function careTask(page: ContentPage, language: Language, basis: Inventory['basis']): CreateTask {
  const { say, stated, age } = wording(language, basis)
  const { action, reason, urgency } = page.care
  const rule = Rule.safeParse(reason)
  const text = rule.success && ruleText(rule.data, language)
  return {
    from: 'free',
    priority: priority[urgency ?? 'low'],
    task: {
      subject: 'care:' + page.pageId,
      goal: say(careTexts[action]) + ': ' + short(page.path),
      rationale: text ? text.why + ' ' + text.fix : say(careTexts[reason as keyof typeof careTexts]),
      measuredAt:
        rule.success || action === 'remove' || action === 'redirect'
          ? basis.audit?.checkedAt
          : basis.search?.fetchedAt,
      pages: [page.url],
      evidence: [
        ...stated(['Klicks', 'Clicks'], page.search?.clicks),
        ...stated(['Klicks davor', 'Clicks before'], page.search?.previous?.clicks),
        ...stated(['Impressionen', 'Impressions'], page.search?.impressions),
        ...stated(['Position', 'Position'], page.search?.position),
        ...page.findings
          .slice(0, 10)
          .flatMap((finding) => stated(['Befund', 'Finding'], ruleText(finding, language).title)),
        ...age,
      ],
    },
  }
}

// reader reads content, writer opens tasks. For a person in the app both are the same.
type Hands = { reader: Principal; writer: Principal }
async function openTasks(
  db: Database,
  { reader, writer }: Hands,
  workspace: WorkspaceId,
  plan: (tx: Tx, s: Scope, site: Inventory, language: Language) => Promise<Planned>,
) {
  let revision = -1
  const planned = await moduleQuery('content', db, reader, workspace, Planned, async (tx, s) => {
    revision = s.revision
    const { language } = await content.place(tx, s)
    return plan(tx, s, await inventory(tx, s), language === 'de' ? 'de' : 'en')
  })
  return moduleCommand('agents', db, writer, workspace, async (tx, s) => {
    if ((await taskWork.reviewLock(tx, s)).revision !== revision) throw new Fault('conflict')
    const tasks = []
    for (const { id, task, findingKey } of planned) {
      const { packageId, status } = await openTask(tx, s, task, undefined, findingKey)
      tasks.push({ id, taskId: packageId, status })
    }
    return tasks
  })
}

export const careTasks = (db: Database, hands: Hands, workspace: WorkspaceId, names: string[]) =>
  openTasks(db, hands, workspace, async (tx, s, site, language) => {
    const decisions = await decided(tx, s, 'page')
    return names.map((name, i) => {
      const found = namedPage(site, name)
      if (!found) throw new Fault('not_found')
      const page = describe(site, found, decisions, true)
      if (page.care.urgency === null || page.decision)
        throw new Fault('invalid_request', {
          fields: [{ path: `pages.${i}`, issue: 'not_on_care_list' }],
        })
      return {
        id: page.pageId,
        task: careTask(page, language, site.basis),
        findingKey: contentKey(found.readingKey, page.care.reason),
      }
    })
  })

export const linkTasks = (db: Database, hands: Hands, workspace: WorkspaceId, ids: LinkSuggestionId[]) =>
  openTasks(db, hands, workspace, async (tx, s, site, language) => {
    const { say, stated, age } = wording(language, site.basis)
    const links = await openLinks(tx, s, site, ids)
    return links.map(({ id, source, target, idea }) => ({
      id,
      findingKey: contentKey(site.byPath.get(source.path)?.readingKey, id),
      task: {
        from: 'free',
        task: {
          subject: 'internallink:' + id,
          goal: `${say(['Link setzen', 'Add a link'])}: ${short(source.path)} → ${short(target.path)}`,
          rationale: say(linkReasons[idea.reason]),
          pages: [source.url],
          // The audit knows which links already stand on the page.
          measuredAt: site.basis.audit?.checkedAt,
          evidence: [
            { label: say(['Linkziel', 'Link target']), url: target.url },
            ...stated(['Linktext', 'Link text'], idea.anchor),
            ...stated(['Suchanfrage', 'Query'], idea.query?.query),
            ...stated(['Impressionen', 'Impressions'], idea.query?.impressions),
            ...stated(['Position', 'Position'], idea.query?.position),
            ...age,
          ],
        },
      },
    }))
  })

type Step = PageScore['steps'][number]
const named = ({ evidence }: Step) => evidence.terms.join(', ').slice(0, 220).toWellFormed()
// What a step is called and what holds once it is done.
const stepTexts: Record<StepAction, { name: Texts; done: (step: Step) => Texts }> = {
  cover_terms: {
    name: ['Themen ergänzen', 'Cover missing topics'],
    done: (step) => [`Der Text behandelt: ${named(step)}.`, `The text covers: ${named(step)}.`],
  },
  match_intent: {
    name: ['Suchabsicht treffen', 'Match the intent'],
    done: ({ evidence: { query } }) => [
      `Die Seite gibt Menschen, was sie mit „${query}“ suchen.`,
      `The page gives people what they look for with “${query}”.`,
    ],
  },
  fix_headings: {
    name: ['Hauptüberschrift klären', 'Fix the main heading'],
    done: () => ['Die Seite hat genau eine Hauptüberschrift.', 'The page has exactly one main heading.'],
  },
  add_subheadings: {
    name: ['Text gliedern', 'Structure the text'],
    done: ({ evidence: { target } }) => [
      `Zwischenüberschriften im Text: mindestens ${target}.`,
      `Subheadings in the text: at least ${target}.`,
    ],
  },
  simplify: {
    name: ['Einfacher schreiben', 'Write more simply'],
    done: () => [
      'Lange Sätze sind geteilt und schwere Wörter ersetzt.',
      'Long sentences are split and hard words replaced.',
    ],
  },
  update: {
    name: ['Text aktualisieren', 'Update the text'],
    done: () => [
      'Alle Angaben sind geprüft und auf dem heutigen Stand.',
      'Every statement is checked and up to date.',
    ],
  },
  link_page: {
    name: ['Intern verlinken', 'Link to the page'],
    done: ({ evidence: { target } }) => [
      `Eigene Seiten, die hierher verlinken: mindestens ${target}.`,
      `Own pages that link here: at least ${target}.`,
    ],
  },
  cite: {
    name: ['Quellen nennen', 'Name the sources'],
    done: () => [
      'Jede Zahl und jede Studie nennt ihre Quelle.',
      'Every figure and study names its source.',
    ],
  },
}

// Chosen steps of one page as one task. The same steps are the same task, whoever asks.
export async function stepTask(db: Database, hands: Hands, workspace: WorkspaceId, raw: StepTask) {
  const { pageId, actions } = StepTask.parse(raw)
  // Whoever may not open tasks learns that first, whatever the page is like.
  await moduleCommand('agents', db, hands.writer, workspace, () => Promise.resolve(true))
  const [opened] = await openTasks(db, hands, workspace, async (tx, s, site, language) => {
    const { say, stated, age } = wording(language, site.basis)
    const found = await pageScore(tx, s, site, pageId)
    if (!found) throw new Fault('not_found')
    const steps = found.steps.filter(({ action }) => !actions || actions.includes(action))
    // The page was read again since.
    if (actions && steps.length < actions.length)
      throw new Fault('invalid_request', { fields: [{ path: 'actions', issue: 'not_a_step' }] })
    // It has nothing left to do.
    if (!steps.length) throw new Fault('conflict', { reason: 'no_open_steps' })
    const [first] = steps
    const page = site.pages.find(({ urlId }) => urlId === pageId)!
    const { row } = site.search.values(page.path)
    const title =
      steps.length === 1
        ? stepTexts[first!.action].name
        : (['Seite verbessern', 'Improve page'] as const)
    const names = steps.map(({ action }) => action).sort()
    const task: Planned[number]['task'] = {
      from: 'free',
      task: {
        subject: `steps:${pageId}:${names.join('+')}`,
        goal: say(title) + ': ' + short(page.path),
        rationale: say([
          `Bewertung ${found.score} von 100. So viele Punkte bringt jeder Schritt.`,
          `Score ${found.score} of 100. This is what each step adds.`,
        ]),
        pages: [page.url],
        measuredAt: site.basis.audit?.checkedAt,
        evidence: [
          ...steps.flatMap(({ action, gain }) =>
            stated(stepTexts[action].name, '+' + Math.round(gain * 10) / 10),
          ),
          ...stated(['Klicks', 'Clicks'], row?.clicks),
          ...stated(['Impressionen', 'Impressions'], row?.impressions),
          ...stated(['Position', 'Position'], row?.position),
          ...age,
        ],
        acceptance: steps.map((step) => say(stepTexts[step.action].done(step)).slice(0, 300)),
      },
    }
    return [{ id: pageId, task, findingKey: contentKey(page.readingKey, names.join('+')) }]
  })
  const { taskId: packageId, status } = opened!
  return { packageId, status }
}
