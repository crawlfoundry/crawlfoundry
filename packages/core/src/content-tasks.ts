import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  ContentPage,
  LinkSuggestion,
  LinkSuggestionId,
} from '@crawlfoundry/contracts/agent/content'
import { ruleText } from '@crawlfoundry/contracts/audit-export'
import { careTexts } from '@crawlfoundry/contracts/content-signals'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { CreateTask } from '@crawlfoundry/contracts/task-work'
import { content, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { openLinks } from './content-links.ts'
import { decided, describe, inventory, namedPage, type Inventory } from './content.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { openTask } from './task-work.ts'

// Care of pages and missing links as tasks of the Action Center. A page or a link is one
// task, however often and by whom it is asked for. The task keeps the figures behind it.

type Language = 'de' | 'en'
type Texts = readonly [de: string, en: string]
const Planned = z.array(z.strictObject({ id: z.string(), task: CreateTask }))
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
      // A rule was read by the audit, every other reason comes from the search data.
      measuredAt: rule.success ? basis.audit?.checkedAt : basis.search?.fetchedAt,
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
  const planned = await moduleQuery('content', db, reader, workspace, Planned, async (tx, s) => {
    const { language } = await content.place(tx, s)
    return plan(tx, s, await inventory(tx, s), language === 'de' ? 'de' : 'en')
  })
  return moduleCommand('agents', db, writer, workspace, async (tx, s) => {
    const tasks = []
    for (const { id, task } of planned) {
      const { packageId, status } = await openTask(tx, s, task)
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
      const page = describe(site, found, decisions)
      if (page.care.urgency === null || page.decision)
        throw new Fault('invalid_request', {
          fields: [{ path: `pages.${i}`, issue: 'not_on_care_list' }],
        })
      return { id: page.pageId, task: careTask(page, language, site.basis) }
    })
  })

export const linkTasks = (db: Database, hands: Hands, workspace: WorkspaceId, ids: LinkSuggestionId[]) =>
  openTasks(db, hands, workspace, async (tx, s, site, language) => {
    const { say, stated, age } = wording(language, site.basis)
    const links = await openLinks(tx, s, site, ids)
    return links.map(({ id, source, target, idea }) => ({
      id,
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
