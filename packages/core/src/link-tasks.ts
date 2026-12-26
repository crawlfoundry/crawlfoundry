import type { StatedEvidence } from '@crawlfoundry/contracts/agents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import type { Database, Principal } from '@crawlfoundry/database'
import { competitorInsightService } from './competitor-insights.ts'
import { Fault } from './fault.ts'
import { linkInsightService } from './link-insights.ts'
import { siteLocale } from './market-access.ts'
import { moduleCommand } from './modules.ts'
import { linkGapTask, openTask } from './task-work.ts'

// Links worth winning as tasks of the Action Center: domains that link to competitors only, and
// domains whose link to the website is gone. One domain is one task, whatever it came from.
export const linkTaskLimit = 20
// reader reads links, writer opens tasks. For a person in the app both are the same.
export type LinkTaskHands = { reader: Principal; writer: Principal }
export type LinkTask = {
  domain: string
  taskId: TaskCreated['packageId']
  status: TaskCreated['status']
}
type Say = (de: string, en: string) => string
type Found = { reason: string; evidence: StatedEvidence[]; measuredAt: number | undefined }

// The newest of the lists that show it. A task done later than that is not opened again.
const readOn = (days: string[]) =>
  days.length ? Math.max(...days.map((day) => Date.parse(day))) : undefined

const stated = (label: string, value: string | number | null | undefined): StatedEvidence[] =>
  value === null || value === undefined ? [] : [{ label, value }]

async function open(
  db: Database,
  { reader, writer }: LinkTaskHands,
  site: WorkspaceId,
  names: string[],
  issue: string,
  read: (say: Say, domains: string[]) => Promise<Map<string, Found>>,
): Promise<LinkTask[]> {
  const domains = [...new Set(names.map((name) => name.toLowerCase()))]
  const language = await siteLocale(db, reader, site)
  const found = await read((de, en) => (language === 'de' ? de : en), domains)
  const planned = domains.map((domain) => {
    const known = found.get(domain)
    if (!known)
      throw new Fault('invalid_request', {
        fields: [
          { path: `domains.${String(names.findIndex((name) => name.toLowerCase() === domain))}`, issue },
        ],
      })
    return { domain, task: linkGapTask({ domain, ...known }, language) }
  })
  // All of them or none.
  return moduleCommand('agents', db, writer, site, async (tx, s) => {
    const tasks: LinkTask[] = []
    for (const { domain, task } of planned) {
      const { packageId, status } = await openTask(tx, s, task)
      tasks.push({ domain, taskId: packageId, status })
    }
    return tasks
  })
}

export const linkGapTasks = (db: Database, hands: LinkTaskHands, site: WorkspaceId, names: string[]) =>
  open(db, hands, site, names, 'no_gap', async (say, domains) => {
    const { rows, compared } = await competitorInsightService(db).linkGaps(hands.reader, site, {
      domains,
      limit: linkTaskLimit,
    })
    return new Map(
      rows.map((row) => [
        row.domain,
        {
          reason: say(
            'Verlinkt auf Wettbewerber und nicht auf diese Website.',
            'Links to competitors and not to this website.',
          ),
          measuredAt: readOn(
            compared.filter((list) => row.rivals.includes(list.domain)).map((list) => list.day),
          ),
          evidence: [
            ...stated(say('Verlinkt auf', 'Links to'), row.rivals.slice(0, 5).join(', ')),
            ...stated(say('Links dorthin', 'Links to them'), row.links),
            ...stated(say('Autorität der Domain', 'Authority of the domain'), row.authority),
            ...stated(say('Notiz', 'Note'), row.note?.slice(0, 300)),
          ],
        },
      ]),
    )
  })

export const lostLinkTasks = (
  db: Database,
  hands: LinkTaskHands,
  site: WorkspaceId,
  { domains: names, ...days }: { domains: string[]; from?: string; to?: string },
) =>
  open(db, hands, site, names, 'not_lost', async (say, domains) => {
    const lost = (of: 'domains' | 'links') =>
      linkInsightService(db).changes(hands.reader, site, {
        ...{ of, domains, ...days },
        ...{ state: 'lost', limit: of === 'links' ? 100 : linkTaskLimit },
      })
    const { rows, earlier, later } = await lost('domains')
    // The single links tell which page to ask about, if they are saved.
    const { rows: links } = rows.length ? await lost('links') : { rows: [] }
    return new Map(
      rows.map((row) => [
        row.domain,
        {
          reason: say(
            'Hat auf diese Website verlinkt. Der Link ist weg.',
            'Used to link to this website. The link is gone.',
          ),
          measuredAt: readOn(later ? [later.day] : []),
          evidence: [
            ...stated(say('Zuletzt gesehen', 'Last seen'), earlier?.day),
            ...stated(say('Nicht mehr gefunden', 'No longer found'), later?.day),
            ...stated(say('Links vorher', 'Links before'), row.links),
            ...stated(say('Autorität der Domain', 'Authority of the domain'), row.authority),
            ...[
              ...new Set(
                [...links, row].flatMap((link) => (link.domain === row.domain ? link.from : [])),
              ),
            ]
              .flatMap((from) => (from && URL.canParse(from) && from.length <= 1024 ? [from] : []))
              .slice(0, 5)
              .map((url) => ({ label: say('Seite mit dem Link', 'Page with the link'), url })),
          ],
        },
      ]),
    )
  })
